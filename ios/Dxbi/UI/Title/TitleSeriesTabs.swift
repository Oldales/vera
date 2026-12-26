import SwiftUI

// A show's two tabs once a season is open, Episodes | Cast, Extras & More: a tap or a swipe goes from one to the other, and the
// bar stays under the page's own once it gets there (VeraFilmPage.kt, VeraTabPager.kt).

/** Where a swipe ends, and where the page stands on the other tab */
enum TitleTabRules {
    /** A flick, points a second */
    static let flick: CGFloat = 400

    /**
     * How far the page is scrolled on the tab that comes. nil: it stays where it is, since what's over the tabs still shows. With
     * the bar at the top, that tab is where it was left, or at its start
     */
    static func target(now: CGFloat, pinAt: CGFloat, kept: CGFloat?) -> CGFloat? {
        now < pinAt ? nil : max(kept ?? pinAt, pinAt)
    }

    /** Let go at [drag] (toward the other tab when it has the sign of [side]): past half, or with a flick that way */
    static func goes(drag: CGFloat, side: CGFloat, width: CGFloat, velocity: CGFloat) -> Bool {
        let gone = drag * side, speed = velocity * side
        guard width > 0, gone > 0, speed > -flick else { return false }
        return speed > flick || gone > width / 2
    }
}

/** Which tab the page is on, and the slide to the other one */
@MainActor @Observable
final class TitleTabs {
    typealias Tab = TitleSeriesTabBar.Tab

    private(set) var selected = Tab.episodes
    /** The one sliding in beside it */
    private(set) var coming: Tab?
    /** How far [selected] is from its place */
    private(set) var drag: CGFloat = 0
    /** How much lower than its place [coming] is drawn: it moves there with the page, once it's the one shown */
    private(set) var drop: CGFloat = 0
    /** The bar has reached the page's own: it stays there */
    private(set) var pinned = false
    /** How far the page is scrolled, to put it somewhere else */
    var place = ScrollPosition(edge: .top)

    @ObservationIgnored private var width: CGFloat = 0
    @ObservationIgnored private var y: CGFloat = 0
    /** How far it's scrolled when the bar gets there */
    @ObservationIgnored private var pinAt = CGFloat.infinity
    @ObservationIgnored private var kept: [Tab: CGFloat] = [:]
    @ObservationIgnored private var past = false
    @ObservationIgnored private var quietUntil = Date.distantPast

    /** A finger that swipes may let go on something that can be tapped: that's no tap (an episode would play) */
    var quiet: Bool { coming != nil || Date() < quietUntil }

    /** Where the line under the tabs is: 0 the first, 1 the second */
    var progress: CGFloat {
        guard width > 0 else { return CGFloat(Self.order(selected)) }
        return min(max(CGFloat(Self.order(selected)) - drag / width, 0), 1)
    }

    static func order(_ tab: Tab) -> Int { Tab.allCases.firstIndex(of: tab) ?? 0 }

    func shows(_ tab: Tab) -> Bool { tab == selected || tab == coming }
    func x(_ tab: Tab) -> CGFloat { tab == coming ? drag - side * width : drag }

    /** Which way the pages go for the one that comes: -1 to the left */
    private var side: CGFloat {
        guard let coming else { return 0 }
        return Self.order(coming) > Self.order(selected) ? -1 : 1
    }

    // MARK: - Where the page is

    func scrolled(to y: CGFloat) {
        self.y = y
        look()
    }

    /** The bar is at [top] in the page, whose own bar is [bar] high */
    func placed(at top: CGFloat, under bar: CGFloat) {
        pinAt = top - bar
        look()
    }

    func room(_ width: CGFloat) { self.width = width }

    private func look() {
        let now = y >= pinAt - 1
        if now != pinned { pinned = now }
    }

    /** Another season: its episodes, from the start */
    func reset() {
        coming = nil
        drag = 0
        drop = 0
        selected = .episodes
        kept = [:]
    }

    // MARK: - To the other tab

    /** The tab on that side (-1: the pages go left), when there is one */
    func beside(_ side: CGFloat) -> Tab? {
        let at = Self.order(selected) + (side < 0 ? 1 : -1)
        return coming == nil && width > 0 && Tab.allCases.indices.contains(at) ? Tab.allCases[at] : nil
    }

    func begin(_ tab: Tab) {
        guard coming == nil, tab != selected else { return }
        drop = TitleTabRules.target(now: y, pinAt: pinAt, kept: kept[tab]).map { y - $0 } ?? 0
        past = false
        coming = tab
    }

    func move(_ by: CGFloat) {
        guard coming != nil else { return }
        drag = side * min(max(by * side, 0), width)
        // (a tick as it goes past half, either way)
        let now = abs(drag) > width / 2
        if now != past {
            past = now
            VeraHaptics.tick()
        }
    }

    func end(velocity: CGFloat, calm: Bool) {
        guard coming != nil else { return }
        settle(TitleTabRules.goes(drag: drag, side: side, width: width, velocity: velocity), calm: calm)
    }

    func cancel(calm: Bool) { if coming != nil { settle(false, calm: calm) } }

    /** Tapped */
    func go(to tab: Tab, calm: Bool) {
        guard coming == nil, tab != selected else { return }
        begin(tab)
        if calm || width == 0 { return finish(true) }
        // (drawn beside it first: what comes in with the slide itself would be at its end at once)
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(20))
            if coming == tab { settle(true, calm: false) }
        }
    }

    private func settle(_ goes: Bool, calm: Bool) {
        let end = goes ? side * width : 0
        if calm || drag == end { return finish(goes) }
        let tab = coming
        withAnimation(VeraMotion.out(VeraMotion.move)) { drag = end } completion: { [weak self] in
            guard let self, self.coming == tab else { return }
            self.finish(goes)
        }
    }

    private func finish(_ goes: Bool) {
        guard let tab = coming else { return }
        quietUntil = Date().addingTimeInterval(0.25)
        var still = Transaction()
        still.disablesAnimations = true
        withTransaction(still) {
            if goes {
                kept[selected] = y
                selected = tab
                // (what was drawn lower is in its place now, so the page goes up as much: nothing moves on screen)
                if drop != 0 { place.scrollTo(y: y - drop) }
            }
            coming = nil
            drag = 0
            drop = 0
        }
    }
}

/** The bar: in the page, and once more under the page's own while it's pinned */
struct TitleSeriesTabBar: View {
    enum Tab: String, CaseIterable {
        case episodes = "Episodes"
        case extras = "Cast, Extras & More"
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var tabs: TitleTabs
    @State private var lines: [Tab: CGRect] = [:]

    private static let row = "titleTabs"

    var body: some View {
        VStack(spacing: 0) {
            ScrollView(.horizontal) {
                HStack(spacing: VeraSpace.xl) {
                    ForEach(Tab.allCases, id: \.self) { tab in
                        let on = TitleTabs.order(tab) == (tabs.progress < 0.5 ? 0 : 1)
                        Button {
                            VeraHaptics.tick()
                            tabs.go(to: tab, calm: reduceMotion)
                        } label: {
                            VStack(spacing: VeraSpace.sm) {
                                Text(tab.rawValue)
                                    .veraFont(.card)
                                    .foregroundStyle(on ? Dx.ivory : Dx.muted)
                                    .lineLimit(1)
                                Color.clear
                                    .frame(height: 2.5)
                                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(Self.row)) } action: { lines[tab] = $0 }
                            }
                            .frame(minHeight: VeraSize.touch)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(tabs.selected == tab ? .isSelected : [])
                    }
                }
                .overlay(alignment: .topLeading) { line }
                .coordinateSpace(.named(Self.row))
                .padding(.horizontal, VeraSpace.gutter)
            }
            .scrollIndicators(.hidden)
            Rectangle().fill(Dx.hairline).frame(height: 1)
        }
    }

    /** Goes along with the pages */
    @ViewBuilder
    private var line: some View {
        if let from = lines[.episodes], let to = lines[.extras] {
            let at = tabs.progress
            Rectangle()
                .fill(Dx.accent)
                .frame(width: from.width + (to.width - from.width) * at, height: from.height)
                .offset(x: from.minX + (to.minX - from.minX) * at, y: from.minY)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
    }
}

/** What's under the bar: the tab that's chosen, and the one sliding in beside it. At least [room] high, so the bar can stay pinned */
struct TitleTabPages<Episodes: View, Extras: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var tabs: TitleTabs
    var room: CGFloat
    @ViewBuilder var episodes: Episodes
    @ViewBuilder var extras: Extras

    var body: some View {
        ZStack(alignment: .top) {
            if tabs.shows(.episodes) { page(.episodes, episodes) }
            if tabs.shows(.extras) { page(.extras, extras) }
        }
        .frame(maxWidth: .infinity, minHeight: max(room, 0), alignment: .top)
        .contentShape(.rect)
        .gesture(TitleTabPan(tabs: tabs, calm: reduceMotion))
    }

    private func page(_ tab: TitleTabs.Tab, _ content: some View) -> some View {
        content
            .frame(maxWidth: .infinity, alignment: .topLeading)
            .offset(x: tabs.x(tab), y: tab == tabs.coming ? tabs.drop : 0)
            .accessibilityHidden(tab != tabs.selected)
            .transition(.identity)
    }
}

/**
 * A sideways drag over the pages. Not one that starts at the screen's edge (that goes back) or on a row that scrolls sideways
 * itself, and only toward a tab there is: on Episodes a swipe to the right is still Back's
 */
struct TitleTabPan: UIGestureRecognizerRepresentable {
    var tabs: TitleTabs
    var calm: Bool

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator(tabs) }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        return pan
    }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        switch pan.state {
        case .began:
            if let tab = tabs.beside(Coordinator.side(pan)) { tabs.begin(tab) }
            tabs.move(pan.translation(in: pan.view).x)
        case .changed: tabs.move(pan.translation(in: pan.view).x)
        case .ended: tabs.end(velocity: pan.velocity(in: pan.view).x, calm: calm)
        case .cancelled, .failed: tabs.cancel(calm: calm)
        default: break
        }
    }

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        private let tabs: TitleTabs
        init(_ tabs: TitleTabs) { self.tabs = tabs }

        static func side(_ pan: UIPanGestureRecognizer) -> CGFloat {
            let gone = pan.translation(in: pan.view).x
            return (gone != 0 ? gone : pan.velocity(in: pan.view).x) < 0 ? -1 : 1
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            var view = touch.view
            while let here = view, here !== gestureRecognizer.view {
                if let row = here as? UIScrollView, row.contentSize.width > row.bounds.width + 1 { return false }
                view = here.superview
            }
            return touch.location(in: nil).x > 24
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let pan = gestureRecognizer as? UIPanGestureRecognizer else { return true }
            let gone = pan.translation(in: pan.view), speed = pan.velocity(in: pan.view)
            let way = gone == .zero ? speed : gone
            return abs(way.x) > abs(way.y) * 1.3 && tabs.beside(Self.side(pan)) != nil
        }

        /** Back by a swipe anywhere (iOS 26) waits until this one says it isn't its own. At the edge Back goes first */
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            other is UIPanGestureRecognizer && !(other is UIScreenEdgePanGestureRecognizer) && !(other.view is UIScrollView)
        }
    }
}
