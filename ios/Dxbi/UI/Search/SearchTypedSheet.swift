import SwiftUI

/** Which tab of the Filter & Sort sheet is active */
enum SearchSheetTab: String, CaseIterable {
    case filter, sort

    var label: String {
        switch self {
        case .filter: "Filter"
        case .sort: "Sort"
        }
    }
}

/**
 * Filter & Sort sheet for typed search results, matching Android's `SearchTypedSheet` (`VeraSearchSheet.kt`).
 * Changes apply live to the results behind the sheet.
 */
struct SearchTypedSheet: View {
    var lane: SearchLane
    @State var tab: SearchSheetTab
    @State private var scrollHeight: CGFloat?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var textSize

    private var choices: SearchChoices { lane.choices }
    private var resultCount: Int { lane.page?.count ?? 0 }

    private var footText: String {
        "\(resultCount.formatted()) \(resultCount == 1 ? "title" : "titles") · changes apply live"
    }

    private var sheetContentHeight: CGFloat? {
        scrollHeight.map { $0 + VeraSize.touch + (tab == .filter ? 56 : 0) }
    }

    var body: some View {
        VeraSheet(
            title: "Filter & Sort",
            detents: textSize.isAccessibilitySize ? [.large] : [.fraction(0.64), .large],
            contentHeight: sheetContentHeight
        ) {
            VStack(spacing: 0) {
                tabBar
                Divider().overlay(Dx.hairline)
                if tab == .filter {
                    filterBody
                    footerBar
                } else {
                    sortBody
                }
            }
        }
    }

    // MARK: - Filter / Sort tabs

    private var tabBar: some View {
        HStack(spacing: 0) {
            ForEach(SearchSheetTab.allCases, id: \.self) { item in
                let selected = tab == item
                Button {
                    VeraHaptics.tick()
                    withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) {
                        tab = item
                    }
                } label: {
                    VStack(spacing: 0) {
                        Text(item.label)
                            .veraFont(.control)
                            .foregroundStyle(selected ? Dx.ivory : Dx.muted)
                            .frame(maxWidth: .infinity, minHeight: VeraSize.touch)
                        Capsule()
                            .fill(selected ? Dx.accent : Color.clear)
                            .frame(width: 44, height: VeraSize.progress)
                    }
                    .frame(maxWidth: .infinity)
                    .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.96))
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    // MARK: - Filter tab

    private var filterBody: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if !lane.hasTmdb {
                    Text("Add a TMDB key in Vera settings for genre and rating filters")
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                        .padding(.vertical, VeraSpace.lg)
                } else {
                    sheetGroup("Minimum rating", first: true) {
                        SearchFlowLayout(spacing: VeraSpace.sm) {
                            ForEach([0, 6, 7, 8], id: \.self) { rating in
                                Chip(
                                    text: rating == 0 ? "Any" : "\(rating)+",
                                    on: choices.rating == rating
                                ) {
                                    var next = choices
                                    next.rating = rating
                                    lane.updateChoices(next)
                                }
                            }
                        }
                    }
                }

                let range = SearchDecades.range(of: choices.decades)
                sheetGroup(
                    "Decades",
                    value: SearchDecades.sliderLabel(lo: range.lo, hi: range.hi),
                    first: !lane.hasTmdb
                ) {
                    SearchDecadeRangeSlider(lo: range.lo, hi: range.hi) { nextLo, nextHi in
                        var next = choices
                        next.decades = SearchDecades.set(from: nextLo, to: nextHi)
                        lane.updateChoices(next)
                    }
                }

                Divider().overlay(Dx.hairline)
                Toggle(isOn: Binding(
                    get: { choices.hideWatched },
                    set: { value in
                        VeraHaptics.tick()
                        var next = choices
                        next.hideWatched = value
                        lane.updateChoices(next)
                    }
                )) {
                    VStack(alignment: .leading, spacing: VeraSpace.hair) {
                        Text("Hide what I've watched").veraFont(.body).foregroundStyle(Dx.text)
                        Text("Just for this profile").veraFont(.meta).foregroundStyle(Dx.muted)
                    }
                }
                .tint(Dx.accent)
                .frame(minHeight: 48)
                .padding(.vertical, VeraSpace.xs)

                if lane.hasTmdb {
                    Divider().overlay(Dx.hairline)
                    NavigationLink {
                        SearchTypedGenrePicker(lane: lane)
                    } label: {
                        HStack(spacing: VeraSpace.sm) {
                            Text("Genres").veraFont(.body).foregroundStyle(Dx.text)
                            Spacer(minLength: VeraSpace.sm)
                            Text(lane.genresSummary)
                                .veraFont(.meta)
                                .foregroundStyle(Dx.muted)
                                .lineLimit(1)
                            Image(systemName: "chevron.right")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(Dx.muted)
                                .accessibilityHidden(true)
                        }
                        .frame(minHeight: 48)
                        .contentShape(.rect)
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.98))
                }
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.bottom, VeraSpace.sm)
        }
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { _, height in
            guard height > 0 else { return }
            let rounded = ceil(height)
            if abs(rounded - (scrollHeight ?? 0)) >= 2 { scrollHeight = rounded }
        }
    }

    // MARK: - Sort tab

    private var sortBody: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(SearchChoices.orders(tmdb: lane.hasTmdb), id: \.self) { order in
                    let selected = choices.order == order
                    let turns = order == .rated
                    Button {
                        VeraHaptics.tick()
                        var next = choices
                        next.selectOrder(order)
                        lane.updateChoices(next)
                    } label: {
                        HStack(spacing: VeraSpace.lg) {
                            ZStack {
                                if selected && turns {
                                    Image(systemName: "arrow.down")
                                        .font(.system(size: 16, weight: .semibold))
                                        .foregroundStyle(Dx.accent)
                                        .rotationEffect(.degrees(choices.reverse ? 180 : 0))
                                        .animation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui)), value: choices.reverse)
                                } else if selected {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 16, weight: .semibold))
                                        .foregroundStyle(Dx.accent)
                                }
                            }
                            .frame(width: 22)
                            .accessibilityHidden(true)

                            let labelLayout = textSize.isAccessibilitySize
                                ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.hair))
                                : AnyLayout(HStackLayout(spacing: VeraSpace.sm))
                            labelLayout {
                                Text(order.label)
                                    .veraFont(selected ? .control : .body)
                                    .foregroundStyle(Dx.text)
                                    .frame(maxWidth: .infinity, alignment: .leading)

                                if selected && turns {
                                    Text(choices.ratedDirectionLabel)
                                        .veraFont(.meta)
                                        .foregroundStyle(Dx.muted)
                                }
                            }
                        }
                        .frame(minHeight: 56)
                        .padding(.vertical, textSize.isAccessibilitySize ? VeraSpace.xs : 0)
                        .contentShape(.rect)
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.98))
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityValue(selected && turns ? choices.ratedDirectionLabel : "")
                    .accessibilityHint(selected && turns ? "Tap again to turn around" : "")
                }

                if lane.hasTmdb {
                    Text("Tap Highest rated again to turn it around")
                        .veraFont(.meta)
                        .foregroundStyle(Dx.muted)
                        .padding(.top, VeraSpace.md)
                }
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.bottom, VeraSpace.xl)
        }
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { _, height in
            guard height > 0 else { return }
            let rounded = ceil(height)
            if abs(rounded - (scrollHeight ?? 0)) >= 2 { scrollHeight = rounded }
        }
    }

    // MARK: - Footer

    private var footerBar: some View {
        VStack(spacing: 0) {
            Divider().overlay(Dx.hairline)
            let layout = textSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.xs))
                : AnyLayout(HStackLayout(spacing: VeraSpace.md))
            layout {
                Text(footText)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button {
                    VeraHaptics.tick()
                    lane.updateChoices(choices.cleared)
                } label: {
                    Text("Reset")
                        .veraFont(.control)
                        .foregroundStyle(choices.hasSheetChanges ? Dx.ivory : Dx.quiet)
                        .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch, alignment: textSize.isAccessibilitySize ? .leading : .trailing)
                        .contentShape(.rect)
                }
                .disabled(!choices.hasSheetChanges)
                .buttonStyle(VeraPressStyle(scale: 0.96))
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.xs)
        }
    }

    @ViewBuilder
    private func sheetGroup<Content: View>(
        _ label: String,
        value: String? = nil,
        first: Bool = false,
        @ViewBuilder content: () -> Content
    ) -> some View {
        if !first { Divider().overlay(Dx.hairline) }
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            HStack {
                Text(label).veraFont(.meta).foregroundStyle(Dx.muted)
                Spacer(minLength: VeraSpace.sm)
                if let value { Text(value).veraFont(.meta).foregroundStyle(Dx.text) }
            }
            content()
        }
        .padding(.top, VeraSpace.sm)
        .padding(.bottom, VeraSpace.md)
    }
}

// MARK: - Genres sub-page inside the sheet

struct SearchTypedGenrePicker: View {
    var lane: SearchLane
    @Environment(\.dynamicTypeSize) private var textSize

    private var choices: SearchChoices { lane.choices }
    private var genres: [(name: String, count: Int)] { lane.filterGenres }
    private var facts: SearchFound.Facts { lane.found?.facts ?? .none }
    private var resultCount: Int { lane.page?.count ?? 0 }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if genres.isEmpty && facts == .loading {
                        Loading(text: "Getting genres…")
                    } else if genres.isEmpty {
                        Text(facts == .failed ? "Couldn't get genres. Search again to retry." : "No genres for these titles")
                            .veraFont(.small)
                            .foregroundStyle(Dx.muted)
                            .padding(.vertical, VeraSpace.xl)
                    } else {
                        Text("Tap: only · again: hide · again: off")
                            .veraFont(.meta)
                            .foregroundStyle(Dx.muted)
                            .padding(.top, VeraSpace.md)
                            .padding(.bottom, VeraSpace.xs)

                        ForEach(genres, id: \.name) { item in
                            let pick = choices.genres[item.name]
                            Button {
                                VeraHaptics.tick()
                                var next = choices
                                next.toggleGenre(item.name)
                                lane.updateChoices(next)
                            } label: {
                                HStack(spacing: VeraSpace.md) {
                                    let rowLayout = textSize.isAccessibilitySize
                                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.hair))
                                        : AnyLayout(HStackLayout(spacing: VeraSpace.md))
                                    rowLayout {
                                        Text(item.name)
                                            .veraFont(pick == .only ? .control : .body)
                                            .foregroundStyle(pick == .hidden ? Dx.muted : Dx.text)
                                            .strikethrough(pick == .hidden)
                                            .frame(maxWidth: .infinity, alignment: .leading)

                                        Text(genreStatus(pick: pick, count: item.count))
                                            .veraFont(.meta)
                                            .foregroundStyle(pick == .only ? Dx.accent : pick == .hidden ? Dx.muted : Dx.quiet)
                                    }

                                    triStateBox(pick)
                                }
                                .frame(minHeight: 52)
                                .padding(.vertical, textSize.isAccessibilitySize ? VeraSpace.xs : 0)
                                .contentShape(.rect)
                            }
                            .buttonStyle(VeraPressStyle(scale: 0.98))
                            .accessibilityElement(children: .combine)
                            .accessibilityValue(pick == .only ? "only" : pick == .hidden ? "hidden" : "either")
                            Divider().overlay(Dx.hairline)
                        }

                        if facts == .loading || facts == .partial {
                            Text(facts == .loading ? "Still checking some titles…" : "Some titles couldn't be checked")
                                .veraFont(.meta)
                                .foregroundStyle(Dx.quiet)
                                .padding(.top, VeraSpace.sm)
                        }
                    }
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.bottom, VeraSpace.sm)
            }

            Divider().overlay(Dx.hairline)
            let layout = textSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.xs))
                : AnyLayout(HStackLayout(spacing: VeraSpace.md))
            layout {
                Text("\(resultCount.formatted()) \(resultCount == 1 ? "title" : "titles") · changes apply live")
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button {
                    VeraHaptics.tick()
                    lane.updateChoices(choices.cleared)
                } label: {
                    Text("Reset")
                        .veraFont(.control)
                        .foregroundStyle(choices.hasSheetChanges ? Dx.ivory : Dx.quiet)
                        .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch, alignment: textSize.isAccessibilitySize ? .leading : .trailing)
                        .contentShape(.rect)
                }
                .disabled(!choices.hasSheetChanges)
                .buttonStyle(VeraPressStyle(scale: 0.96))
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.xs)
        }
        .background(Dx.surface.ignoresSafeArea())
        .navigationTitle("Genres")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func genreStatus(pick: SearchChoices.Pick?, count: Int) -> String {
        switch pick {
        case .only: "Only · \(count)"
        case .hidden: "Hidden"
        case nil: "\(count)"
        }
    }

    private func triStateBox(_ pick: SearchChoices.Pick?) -> some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.small)
        return ZStack {
            switch pick {
            case .only:
                shape.fill(Dx.accent)
                Image(systemName: "checkmark")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(Dx.onAccent)
            case .hidden:
                shape.fill(Dx.raised)
                shape.strokeBorder(Dx.borderStrong)
                Image(systemName: "minus")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(Dx.muted)
            case nil:
                shape.strokeBorder(Dx.borderStrong)
            }
        }
        .frame(width: 22, height: 22)
        .accessibilityHidden(true)
    }
}

// MARK: - Accessible two-thumb Decades range slider

struct SearchDecadeRangeSlider: View {
    var lo: Int
    var hi: Int
    var onChange: (Int, Int) -> Void

    @State private var activeEnd: SearchDecades.DragEnd?
    /** What this drag turned out to be, once it has gone far enough to tell; nil: not told yet */
    @State private var isSlide: Bool?
    @GestureState private var touching = false
    private let steps = SearchDecades.all.count - 1
    private let thumbSize: CGFloat = 24

    var body: some View {
        VStack(spacing: VeraSpace.xs) {
            GeometryReader { geo in
                let usable = max(geo.size.width - thumbSize, 1)
                let x0 = thumbSize / 2 + usable * CGFloat(lo) / CGFloat(steps)
                let x1 = thumbSize / 2 + usable * CGFloat(hi) / CGFloat(steps)
                let midY = geo.size.height / 2

                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(Dx.fillStrong)
                        .frame(height: 4)
                        .padding(.horizontal, thumbSize / 2)

                    Capsule()
                        .fill(Dx.accent)
                        .frame(width: max(x1 - x0, 4), height: 4)
                        .offset(x: x0)

                    // Tick marks below the track for each decade step
                    ForEach(0...steps, id: \.self) { index in
                        let tx = thumbSize / 2 + usable * CGFloat(index) / CGFloat(steps)
                        Rectangle()
                            .fill(Dx.borderStrong)
                            .frame(width: 1, height: 5)
                            .position(x: tx, y: midY + 9)
                    }

                    thumb(label: "From, decades", value: SearchDecades.name(SearchDecades.all[lo]))
                        .position(x: x0, y: midY)
                        .accessibilityAdjustableAction { direction in
                            switch direction {
                            case .increment: if lo < hi { onChange(lo + 1, hi) }
                            case .decrement: if lo > 0 { onChange(lo - 1, hi) }
                            @unknown default: break
                            }
                        }

                    thumb(label: "Through, decades", value: SearchDecades.name(SearchDecades.all[hi]))
                        .position(x: x1, y: midY)
                        .accessibilityAdjustableAction { direction in
                            switch direction {
                            case .increment: if hi < steps { onChange(lo, hi + 1) }
                            case .decrement: if hi > lo { onChange(lo, hi - 1) }
                            @unknown default: break
                            }
                        }
                }
                .contentShape(.rect)
                .coordinateSpace(name: "decadeSlider")
                .onTapGesture(coordinateSpace: .named("decadeSlider")) { at in
                    let step = stepFor(x: at.x, usable: usable)
                    move(SearchDecades.pickDragEnd(lo: lo, hi: hi, startStep: step, dragDeltaX: CGFloat(step - lo)), to: step)
                }
                // (beside the sheet's own scroll, which a finger going up or down is for: this one only follows a sideways drag)
                .simultaneousGesture(
                    DragGesture(minimumDistance: 10, coordinateSpace: .named("decadeSlider"))
                        .updating($touching) { _, on, _ in on = true }
                        .onChanged { drag in
                            let sideways: Bool = isSlide ?? SearchDecades.isSlide(drag.translation)
                            isSlide = sideways
                            guard sideways else { return }
                            let end: SearchDecades.DragEnd = activeEnd ?? SearchDecades.pickDragEnd(
                                lo: lo,
                                hi: hi,
                                startStep: stepFor(x: drag.startLocation.x, usable: usable),
                                dragDeltaX: drag.translation.width
                            )
                            activeEnd = end
                            move(end, to: stepFor(x: drag.location.x, usable: usable))
                        }
                )
                // (also when the scroll takes the finger over, which ends no drag)
                .onChange(of: touching) { _, on in
                    if !on { activeEnd = nil; isSlide = nil }
                }
            }
            .frame(height: VeraSize.touch)

            HStack(spacing: VeraSpace.sm) {
                Text("Older")
                    .veraFont(.meta)
                    .foregroundStyle(Dx.quiet)
                    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                Spacer(minLength: VeraSpace.xs)
                Text("1970s")
                    .veraFont(.meta)
                    .foregroundStyle(Dx.quiet)
                    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                Spacer(minLength: VeraSpace.xs)
                Text("2020s")
                    .veraFont(.meta)
                    .foregroundStyle(Dx.quiet)
                    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
            }
        }
    }

    private func move(_ end: SearchDecades.DragEnd, to step: Int) {
        let updated = SearchDecades.applyDrag(end: end, lo: lo, hi: hi, step: step)
        guard updated.lo != lo || updated.hi != hi else { return }
        VeraHaptics.tick()
        onChange(updated.lo, updated.hi)
    }

    private func stepFor(x: CGFloat, usable: CGFloat) -> Int {
        let ratio = (x - thumbSize / 2) / usable
        let raw = Int((ratio * CGFloat(steps)).rounded())
        return max(0, min(steps, raw))
    }

    private func thumb(label: String, value: String) -> some View {
        Circle()
            .fill(Dx.ivory)
            .frame(width: thumbSize, height: thumbSize)
            .frame(width: VeraSize.touch, height: VeraSize.touch)
            .contentShape(.circle)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label)
            .accessibilityValue(value)
    }
}

// MARK: - Wrapping chip layout

struct SearchFlowLayout: Layout {
    var spacing: CGFloat = VeraSpace.sm

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxWidth = proposal.width ?? .infinity
        var x: CGFloat = 0
        var y: CGFloat = 0
        var rowHeight: CGFloat = 0
        var widest: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > maxWidth {
                x = 0
                y += rowHeight + spacing
                rowHeight = 0
            }
            widest = max(widest, x + size.width)
            rowHeight = max(rowHeight, size.height)
            x += size.width + spacing
        }
        return CGSize(width: min(widest, maxWidth), height: y + rowHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        var y = bounds.minY
        var rowHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if x > bounds.minX && x + size.width > bounds.maxX {
                x = bounds.minX
                y += rowHeight + spacing
                rowHeight = 0
            }
            subview.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            rowHeight = max(rowHeight, size.height)
            x += size.width + spacing
        }
    }
}
