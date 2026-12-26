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
