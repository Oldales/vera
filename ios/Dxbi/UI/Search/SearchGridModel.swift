import Foundation
import Observation

/**
 * What one Browse grid shows. It belongs to the page, so the choices, the titles and the place in the list are still there
 * after a title page. A choice shows at once, before the engine has said what it leads to.
 */
@MainActor
@Observable
final class SearchGridModel {
    /** The list it was opened with, or the one picked since */
    private(set) var list: SearchLane.GridTarget?
    private(set) var state: BrowseState?
    /** Nothing came at all */
    private(set) var failed = false
    /** A choice the engine hasn't answered yet */
    private var pending: BrowseGrid?

    @ObservationIgnored private let shared: VeraShared
    @ObservationIgnored private var session: BrowseSession?
    @ObservationIgnored private var reading: Task<Void, Never>?
    @ObservationIgnored private var openedKey: String?
    /** All, Films or Series was tapped: the engine changes the genres with it, so only the type says it has answered */
    @ObservationIgnored private var typeOnly = false
    @ObservationIgnored private var answers = 0

    init(shared: VeraShared = .shared) { self.shared = shared }

    deinit { reading?.cancel() }

    // MARK: - What to show

    /** The choices as they are on screen */
    var grid: BrowseGrid { pending ?? state?.grid ?? list?.grid ?? BrowseGrid([:]) }
    var genres: [(id: String, name: String)] { state?.genres ?? [] }
    var keyed: Bool { state?.keyed ?? true }
    var name: String {
        if let state, !state.heading.name.isEmpty { return state.heading.name }
        return list?.title ?? "Browse"
    }
    var line: String { state?.heading.line ?? list?.line ?? "" }

    var order: (sort: String, reverse: Bool) {
        if let pending { return (sort: pending.sort, reverse: pending.reverse) }
        return state?.order ?? (sort: grid.sort, reverse: grid.reverse)
    }

    private var opened: (type: String, sort: String) { state?.opened ?? (type: grid.type, sort: grid.sort) }
    var changed: Bool { state != nil && grid.changed(from: opened) }
    var chips: [SearchGridChip] { grid.chips(genres) }
    var hidden: Int { grid.hideWatched ? state?.hidden ?? 0 : 0 }

    // MARK: - Its list

    /** Starts [list], once for the same [key]: coming back to the page changes nothing */
    func open(_ list: SearchLane.GridTarget, key: String) {
        guard key != openedKey else { return }
        openedKey = key
        start(list)
    }

    /** Another list in the same page, with the type that is on */
    func change(to next: SearchLane.GridTarget) {
        var list: SearchLane.GridTarget = next
        list.grid = next.grid.opened(at: grid.type)
        start(list)
    }

    func retry() {
        if state == nil, let list { start(list) } else { session?.retry() }
    }

    private func start(_ next: SearchLane.GridTarget) {
        reading?.cancel()
        list = next
        state = nil
        pending = nil
        failed = false
        let browse: BrowseSession = shared.browse(next.grid)
        session = browse
        reading = Task { [weak self] in
            for await answer in browse.states {
                guard !Task.isCancelled else { return }
                self?.take(answer)
            }
            if !Task.isCancelled { self?.ended() }
        }
    }

    private func ended() {
        if state == nil { failed = true }
    }

    func take(_ answer: BrowseState) {
        state = answer
        guard let wanted = pending else { return }
        answers += 1
        let done: Bool = typeOnly ? answer.grid.type == wanted.type : answer.grid.sameChoices(as: wanted)
        // (it can also have made something else of it: Most watched is Popular without a TMDB key)
        if done || answers >= 3 { pending = nil }
    }

    // MARK: - Choices

    private func expect(_ next: BrowseGrid, typeOnly: Bool = false) {
        pending = next
        self.typeOnly = typeOnly
        answers = 0
    }

    func choose(_ next: BrowseGrid) {
        guard next != grid else { return }
        expect(next)
        session?.show(next)
    }

    func change(_ edit: (inout BrowseGrid) -> Void) {
        var next: BrowseGrid = grid
        edit(&next)
        choose(next)
    }

    func choose(type: String) {
        guard type != grid.type else { return }
        expect(grid.with { $0["type"] = type }, typeOnly: true)
        session?.type(type)
    }

    func choose(sort id: String) {
        if let next = grid.tapped(sort: id, shown: order.sort, keyed: keyed) { choose(next) }
    }

    func choose(genre id: String) { choose(grid.tapped(genre: id, one: state?.oneGenre ?? false)) }

    /** Clear all, and Clear filters */
    func clear() { choose(grid.cleared(sort: opened.sort)) }

    /** Reset in the sheet: the type and the order too */
    func reset() {
        let first: (type: String, sort: String) = opened
        expect(grid.cleared(sort: first.sort).with { $0["type"] = first.type })
        session?.reset()
    }

    /** Out of the list, with the choices kept */
    func leaveList() {
        pending = nil
        session?.leaveList()
    }

    func more() {
        guard let state, state.more, !state.loading, state.error == nil else { return }
        session?.more()
    }
}
