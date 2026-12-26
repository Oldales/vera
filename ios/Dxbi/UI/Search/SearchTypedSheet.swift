import SwiftUI

/** Filter & Sort for typed results (Android's `SearchTypedSheet`). Each change shows behind the sheet at once */
struct SearchTypedSheet: View {
    var lane: SearchLane
    var tab: SearchSheetTab

    var body: some View {
        SearchChoicesSheet(tab: tab) {
            SearchTypedFilters(lane: lane)
        } sort: {
            SearchTypedOrders(lane: lane)
        } foot: {
            SearchTypedFoot(lane: lane)
        }
    }
}

private struct SearchTypedFoot: View {
    var lane: SearchLane

    var body: some View {
        let count: Int = lane.page?.count ?? 0
        let words: String = "\(count.formatted()) \(count == 1 ? "title" : "titles") · changes apply live"
        SearchSheetFoot(text: words, changed: lane.choices.hasSheetChanges) { lane.updateChoices(lane.choices.cleared) }
    }
}

private struct SearchTypedFilters: View {
    var lane: SearchLane

    private var choices: SearchChoices { lane.choices }

    private func change(_ edit: (inout SearchChoices) -> Void) {
        var next: SearchChoices = choices
        edit(&next)
        lane.updateChoices(next)
    }

    var body: some View {
        if lane.hasTmdb {
            ratings
        } else {
            Text("Add a TMDB key in Vera settings for genre and rating filters")
                .veraFont(.small)
                .foregroundStyle(Dx.muted)
                .padding(.vertical, VeraSpace.lg)
        }
        SearchDecadesGroup(decades: choices.decades, first: !lane.hasTmdb) { next in change { $0.decades = next } }
        SearchSheetSwitch(label: "Hide what I've watched", line: "Just for this profile", on: choices.hideWatched) { on in
            change { $0.hideWatched = on }
        }
        if lane.hasTmdb { genres }
    }

    private var ratings: some View {
        SearchSheetGroup(label: "Minimum rating", first: true) {
            SearchFlowLayout(spacing: VeraSpace.sm) {
                ForEach(SearchGridWords.ratings, id: \.self) { value in
                    Chip(text: SearchGridWords.rating(value), on: choices.rating == value) { change { $0.rating = value } }
                }
            }
        }
    }

    @ViewBuilder
    private var genres: some View {
        Divider().overlay(Dx.hairline)
        NavigationLink {
            SearchTypedGenrePicker(lane: lane)
        } label: {
            SearchGenresLine(value: lane.genresSummary)
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
    }
}

private struct SearchTypedOrders: View {
    var lane: SearchLane

    var body: some View {
        ForEach(SearchChoices.orders(tmdb: lane.hasTmdb), id: \.self) { order in row(order) }
        if lane.hasTmdb {
            Text("Tap Highest rated again to turn it around")
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
                .padding(.top, VeraSpace.md)
        }
    }

    private func row(_ order: SearchChoices.Order) -> some View {
        let choices: SearchChoices = lane.choices
        let turns: Bool = order == .rated
        return SearchSortRow(
            label: order.label,
            on: choices.order == order,
            turns: turns,
            reversed: choices.reverse,
            way: turns ? choices.ratedDirectionLabel : nil
        ) {
            var next: SearchChoices = lane.choices
            next.selectOrder(order)
            lane.updateChoices(next)
        }
    }
}

// MARK: - Genres sub-page inside the sheet

private struct SearchTypedGenrePicker: View {
    var lane: SearchLane

    private var genres: [(name: String, count: Int)] { lane.filterGenres }
    private var facts: SearchFound.Facts { lane.found?.facts ?? .none }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) { list }
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.bottom, VeraSpace.sm)
            }
            SearchTypedFoot(lane: lane)
        }
        .background(Dx.surface.ignoresSafeArea())
        .navigationTitle("Genres")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private var list: some View {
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
            ForEach(genres, id: \.name) { item in row(item.name, item.count) }
            if facts == .loading || facts == .partial {
                Text(facts == .loading ? "Still checking some titles…" : "Some titles couldn't be checked")
                    .veraFont(.meta)
                    .foregroundStyle(Dx.quiet)
                    .padding(.top, VeraSpace.sm)
            }
        }
    }

    private func row(_ name: String, _ count: Int) -> some View {
        let pick: SearchChoices.Pick? = lane.choices.genres[name]
        let note: String = pick == .only ? "Only · \(count)" : pick == .hidden ? "Hidden" : "\(count)"
        return SearchGenreRow(name: name, pick: pick, note: note) {
            var next: SearchChoices = lane.choices
            next.toggleGenre(name)
            lane.updateChoices(next)
        }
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
