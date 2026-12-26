import Observation
import SwiftUI

/** Which `page` of which `host` (a tab pager, the app's navigation, a sheet/window) a Lumi is on. */
struct LumiPage: Equatable, Hashable, Sendable {
    let host: String
    let page: String
}

/** How far in front a Lumi stands, from the back. One further back never hides one further in front. */
enum LumiDepth: Int, Comparable, Sendable {
    /** Home's header: part of the page's frame. */
    case frame = 0
    case page = 1
    /** The video's loading curtain, over the app's screens. */
    case curtain = 2
    /** In a sheet or dialog over the app. */
    case over = 3

    static func < (lhs: LumiDepth, rhs: LumiDepth) -> Bool {
        lhs.rawValue < rhs.rawValue
    }
}

/** One Lumi's place in the `LumiLineup` (compared by identity, matching `LumiOnScreen.kt`). */
final class LumiSpot {
    let depth: LumiDepth
    let pages: [LumiPage]

    init(depth: LumiDepth = .page, pages: [LumiPage] = []) {
        self.depth = depth
        self.pages = pages
    }

    /** On two pages of one host: only seen together while one page takes the other's place. */
    func swaps(_ other: LumiSpot) -> Bool {
        pages.contains { a in
            other.pages.contains { b in a.host == b.host && a.page != b.page }
        }
    }
}

/**
 * One Lumi on the screen: the one that came last stays, the others leave, and when it goes away the one before it
 * comes back. One that loads behind an open sheet waits for it. Two pages mid-swipe keep theirs.
 * Mirrors `vera/proofs/OneLumiSpec.lean` and `LumiOnScreen.kt`; compares spots by identity.
 */
@MainActor
@Observable
final class LumiLineup {
    static let app = LumiLineup()

    /** The Lumis that can be seen now, from back to front, and those of one depth in arrival order. */
    private(set) var line: [LumiSpot] = []

    func has(_ spot: LumiSpot) -> Bool {
        line.contains { $0 === spot }
    }

    func arrive(_ spot: LumiSpot) {
        if has(spot) { return }
        let idx = line.firstIndex { $0.depth > spot.depth } ?? line.endIndex
        var next = line
        next.insert(spot, at: idx)
        line = next
    }

    func leave(_ spot: LumiSpot) {
        guard has(spot) else { return }
        line = line.filter { $0 !== spot }
    }

    /** On the screen, and every Lumi after `spot` in the line is on a page it swaps with (`OneLumiSpec.shows`). */
    func shows(_ spot: LumiSpot) -> Bool {
        guard let i = line.firstIndex(where: { $0 === spot }) else { return false }
        if i + 1 >= line.count { return true }
        for j in (i + 1)..<line.count {
            if !spot.swaps(line[j]) { return false }
        }
        return true
    }
}

/** How presence updates a Lumi's fade when on-screen or lineup visibility changes. */
enum LumiFadeAction: Equatable, Sendable {
    case snapOff
    case snap
    case animate
}

/** Off-screen snaps dark at once; coming back on-screen snaps to its current visibility; on-screen changes fade. */
func lumiFadeAction(wasOnScreen: Bool, onScreen: Bool) -> LumiFadeAction {
    if !onScreen { return .snapOff }
    if !wasOnScreen { return .snap }
    return .animate
}

/**
 * Tracks one Lumi's active presence (`geoVisible && scrollVisible && !leaving`) against a `LumiLineup`
 * so clipped views, scrolled-off sheet marks, and cancelled `leaving` transitions stay in sync with `OneLumiSpec`.
 */
@MainActor
@Observable
final class LumiPresence {
    struct Transition: Equatable, Sendable {
        let action: LumiFadeAction
        let nowOnScreen: Bool
        let nowShows: Bool
    }

    @ObservationIgnored private weak var lineup: LumiLineup?
    private(set) var spot: LumiSpot?
    private(set) var mounted = false
    private(set) var onScreen = false
    @ObservationIgnored private var geoVisible = true
    @ObservationIgnored private var scrollVisible = true
    @ObservationIgnored private var leaving = false

    var active: Bool { mounted && geoVisible && scrollVisible && !leaving }

    @discardableResult
    func mount(lineup: LumiLineup, depth: LumiDepth, pages: [LumiPage], leaving: Bool) -> Bool {
        unmount()
        let created = LumiSpot(depth: depth, pages: pages)
        self.lineup = lineup
        self.spot = created
        self.mounted = true
        self.geoVisible = true
        self.scrollVisible = true
        self.leaving = leaving
        if active {
            onScreen = true
            lineup.arrive(created)
            return lineup.shows(created)
        }
        onScreen = false
        return false
    }

    func unmount() {
        if let lineup, let spot { lineup.leave(spot) }
        lineup = nil
        spot = nil
        mounted = false
        onScreen = false
    }

    func setGeoVisible(_ visible: Bool) -> Transition? {
        geoVisible = visible
        return sync()
    }

    func setScrollVisible(_ visible: Bool) -> Transition? {
        scrollVisible = visible
        return sync()
    }

    func setLeaving(_ nowLeaving: Bool) -> Transition? {
        leaving = nowLeaving
        return sync()
    }

    func lineupShowsChanged(_ nowShows: Bool) -> Transition? {
        guard mounted else { return nil }
        return Transition(action: lumiFadeAction(wasOnScreen: onScreen, onScreen: onScreen), nowOnScreen: onScreen, nowShows: nowShows)
    }

    private func sync() -> Transition? {
        guard mounted, let lineup, let spot else { return nil }
        let was = onScreen
        let now = active
        guard now != was else { return nil }
        onScreen = now
        if now {
            lineup.arrive(spot)
        } else {
            lineup.leave(spot)
        }
        let shows = now && lineup.shows(spot)
        return Transition(action: lumiFadeAction(wasOnScreen: was, onScreen: now), nowOnScreen: now, nowShows: shows)
    }
}

extension EnvironmentValues {
    /** The swiped pages the content is on, outermost first. */
    @Entry var lumiPages: [LumiPage] = []
}

extension View {
    /** Marks `self` as `page` of `host`: its Lumis and those of the host's other pages leave each other alone. */
    func lumiPage(host: String, page: String) -> some View {
        modifier(LumiPageModifier(entry: LumiPage(host: host, page: page)))
    }
}

private struct LumiPageModifier: ViewModifier {
    let entry: LumiPage
    @Environment(\.lumiPages) private var pages

    func body(content: Content) -> some View {
        content.environment(\.lumiPages, pages + [entry])
    }
}

/** A Lumi that covers the screen and draws itself (the loading stages): the others leave for it, it always stays. */
struct LumiCoversScreen: View {
    @Environment(\.inSheet) private var inSheet
    @Environment(\.lumiPages) private var pages
    @State private var spot: LumiSpot?

    var body: some View {
        Color.clear
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            .onAppear {
                let effective: LumiDepth = inSheet ? .over : .curtain
                let created = LumiSpot(depth: effective, pages: pages)
                spot = created
                LumiLineup.app.arrive(created)
            }
            .onDisappear {
                if let spot { LumiLineup.app.leave(spot) }
                spot = nil
            }
    }
}
