import Observation
import SwiftUI

// "How was it?": two thumbs beside Play once something is finished, and a line further down to change the answer
// (VeraRatingVisit.kt and VeraRatingBar.kt; RatingBarSpec.lean). What's said teaches For You; nobody else sees it.

enum Thumb: CaseIterable {
    case up, down

    var label: String { self == .up ? "More like this" : "Less like this" }
    var signal: String { self == .up ? "like" : "dislike" }
    var undo: String { self == .up ? "clearLike" : "clearDislike" }
    var icon: String { self == .up ? "hand.thumbsup" : "hand.thumbsdown" }
}

/** What the viewer said about a title, and how often they let the question pass on this phone */
struct ThumbAnswer: Equatable {
    var choice: Thumb?
    var ignored: Int
}

/** The thumbs on one visit to a page. They come by themselves once at most, and only for something finished and not rated yet */
@MainActor
@Observable
final class ThumbVisit {
    private enum Prompt { case waiting, automatic, pending, manual, closing, closed }

    @ObservationIgnored private let request: (String) async -> ThumbAnswer?
    private(set) var saved: ThumbAnswer?
    private var prompt = Prompt.waiting
    /** The answer just given: its thumb stays a moment, and takes it back when it's tapped again */
    private(set) var confirming: Thumb?
    private(set) var busy = false
    private(set) var failed = false
    @ObservationIgnored private var interacted = false
    @ObservationIgnored private var left = false

    var showing: Bool { prompt == .automatic || prompt == .manual }
    /** Just marked as watched: the thumbs come once the answer there is has been read */
    var pending: Bool { prompt == .pending }
    /** Leaving: a tap meant for a thumb doesn't start the video */
    var closing: Bool { prompt == .closing }
    var canEdit: Bool { saved != nil || failed }

    init(_ request: @escaping (String) async -> ThumbAnswer?) { self.request = request }

    func read() async {
        guard !busy else { return }
        busy = true
        let answer = await request("rating")
        busy = false
        failed = answer == nil
        saved = answer
    }

    func offer(finished: Bool) {
        guard let saved, prompt == .waiting, finished, saved.choice == nil, saved.ignored < 3 else { return }
        prompt = .automatic
    }

    func markWatched(_ watched: Bool) {
        confirming = nil
        prompt = watched ? .pending : .closed
        // (what they said before didn't come when the page opened: without it the thumbs never would)
        if watched, failed, saved == nil { Task { await read() } }
    }

    func reveal() {
        if pending, saved != nil, !busy { prompt = .manual }
    }

    /** They went on to something else. True when the question was only looked at: that's counted, and after three it isn't asked */
    @discardableResult
    func close() -> Bool {
        let ignored = prompt == .automatic && !interacted
        prompt = showing || closing ? .closing : .closed
        confirming = nil
        if ignored {
            saved?.ignored += 1
            Task { _ = await request("ratingIgnored") }
        }
        return ignored
    }

    /** They left the page */
    func leave() {
        close()
        left = true
    }

    /** They're back on it: a new visit, which may ask again, as on Android. What they said is known already */
    func back() {
        guard left else { return }
        left = false
        interacted = false
        confirming = nil
        prompt = .waiting
    }

    func finishClose() {
        if closing { prompt = .closed }
    }

    /** [fromBar]: a thumb beside Play, rather than on the line further down */
    func choose(_ thumb: Thumb, fromBar: Bool) async {
        guard !busy, let now = saved else { return }
        if fromBar, !showing || (confirming != nil && confirming != thumb) { return }
        interacted = true
        if !fromBar { close() }
        busy = true
        let answer = await request(now.choice == thumb ? thumb.undo : thumb.signal)
        busy = false
        failed = answer == nil
        guard let answer else { return }
        saved = answer
        if showing { confirming = answer.choice }
    }
}

/** One thumb: a circle that fills when it's the answer */
private struct ThumbButton: View {
    var thumb: Thumb
    var on: Bool
    var action: () -> Void

    var body: some View {
        Button {
            VeraHaptics.tick()
            action()
        } label: {
            Image(systemName: on ? "\(thumb.icon).fill" : thumb.icon)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(on ? Dx.ink : Dx.text)
                .frame(width: 40, height: 40)
                .background(on ? Dx.ivory : Dx.raised, in: .circle)
                .overlay(Circle().strokeBorder(Dx.border))
                .frame(width: VeraSize.touch, height: VeraSize.touch)
                .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.89))
        .accessibilityLabel(on ? "Undo \(thumb.label)" : thumb.label)
    }
}

/** The thumbs beside Play. Play gives them room, and takes it back when they leave */
struct TitleThumbs: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var visit: ThumbVisit

    private var shown: [Thumb] {
        guard visit.showing else { return [] }
        return visit.confirming.map { [$0] } ?? Thumb.allCases
    }

    private var coming: AnyTransition { reduceMotion ? .opacity : .scale(scale: 0.55).combined(with: .opacity) }

    var body: some View {
        HStack(spacing: VeraSpace.xs) {
            ForEach(shown, id: \.self) { thumb in
                ThumbButton(thumb: thumb, on: visit.saved?.choice == thumb) {
                    Task { await visit.choose(thumb, fromBar: true) }
                }
                .disabled(visit.busy)
                .transition(coming)
            }
        }
        .padding(.leading, shown.isEmpty ? 0 : VeraSpace.md)
        // (where the thumbs were stays theirs for a moment: a late tap is theirs, not Play's)
        .background(alignment: .trailing) {
            if visit.closing { Color.clear.frame(width: 100, height: VeraSize.button).contentShape(.rect).onTapGesture {} }
        }
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: shown)
        .task(id: "\(visit.pending)-\(visit.busy)-\(visit.saved != nil)") {
            guard visit.pending, !visit.busy, visit.saved != nil else { return }
            try? await Task.sleep(for: .milliseconds(250))
            if !Task.isCancelled { visit.reveal() }
        }
        .task(id: "\(visit.confirming?.signal ?? "")-\(visit.busy)") {
            guard visit.confirming != nil, !visit.busy else { return }
            try? await Task.sleep(for: .seconds(2.5))
            if !Task.isCancelled { visit.close() }
        }
        .task(id: visit.closing) {
            guard visit.closing else { return }
            try? await Task.sleep(for: .milliseconds(400))
            if !Task.isCancelled { visit.finishClose() }
        }
    }
}

/** "How was it?", or what they said, and a way to change it */
struct TitleThumbsLine: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var visit: ThumbVisit
    /** In the More sheet: the thumbs are there at once, in line with its rows */
    var inline = false
    @State private var editing = false

    private var words: String {
        if visit.failed { return "Couldn't load or save your rating" }
        if inline { return "Your rating" }
        return visit.saved?.choice.map { "You said “\($0.label)”" } ?? "How was it?"
    }

    var body: some View {
        HStack(spacing: VeraSpace.xs) {
            Text(words).veraFont(.body).foregroundStyle(Dx.text).frame(maxWidth: .infinity, alignment: .leading)
            if (editing || inline) && !visit.failed {
                ForEach(Thumb.allCases, id: \.self) { thumb in
                    ThumbButton(thumb: thumb, on: visit.saved?.choice == thumb) {
                        editing = false
                        Task { await visit.choose(thumb, fromBar: false) }
                    }
                }
            } else {
                Button {
                    VeraHaptics.tick()
                    if visit.failed { Task { await visit.read() } } else { editing = true }
                } label: {
                    Text(visit.failed ? "Reload" : visit.saved?.choice == nil ? "Rate" : "Change")
                        .veraFont(.control)
                        .foregroundStyle(Dx.text)
                        .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch, alignment: .trailing)
                        .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.95))
            }
        }
        .disabled(visit.busy)
        .frame(minHeight: VeraSize.touch)
        .padding(.horizontal, inline ? 0 : VeraSpace.gutter)
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui)), value: editing)
    }
}
