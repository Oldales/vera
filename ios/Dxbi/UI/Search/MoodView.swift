import SwiftUI

/**
 * One Mood, Spotlight, Studio/Network, or Genre grid driven by `VeraShared.shared.browse(_:)`.
 * Part 3 adds the full Browse Filter & Sort sheet and context switcher on top of this session.
 */
struct MoodView: View {
    @Environment(Stremio.self) private var stremio
    var id: String

    @State private var session: BrowseSession?
    @State private var state: BrowseState?

    private var lane: SearchLane { stremio.searchLane }
    private var target: SearchLane.GridTarget? { lane.gridTarget(for: id) }

    private var titleText: String {
        let name = state?.heading.name ?? ""
        return name.isEmpty ? (target?.title ?? "Browse") : name
    }

    private var subtitleText: String {
        let line = state?.heading.line ?? ""
        return line.isEmpty ? (target?.line ?? "") : line
    }

    private var dotColor: Color? {
        if let argb = state?.heading.dot, argb != 0 { return Color(veraArgb: argb) }
        return target?.dot
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: VeraSpace.sm) {
                header

                if let state, state.types.count > 1 {
                    typeTabs(state)
                }

                if let state {
                    if let count = state.count, !count.isEmpty {
                        Text(count)
                            .veraFont(.meta)
                            .foregroundStyle(Dx.muted)
                            .padding(.horizontal, VeraSpace.gutter)
                    }

                    if state.hidden > 0 {
                        Text("\(state.hidden.formatted()) you've watched \(state.hidden == 1 ? "is" : "are") hidden")
                            .veraFont(.meta)
                            .foregroundStyle(Dx.quiet)
                            .padding(.horizontal, VeraSpace.gutter)
                    }

                    if !state.titles.isEmpty {
                        PosterGrid(items: state.titles) {
                            if state.more { session?.more() }
                        }
                    }

                    if state.loading {
                        Loading(text: state.titles.isEmpty ? "Loading titles…" : nil)
                    } else if let error = state.error, !error.isEmpty {
                        EmptyState(symbol: "wifi.slash", title: "Couldn't load titles", text: error) {
                            VeraButton(label: "Try again", icon: "arrow.clockwise", kind: .primary) {
                                session?.retry()
                            }
                        }
                    } else if state.titles.isEmpty {
                        EmptyState(symbol: "square.grid.2x2", title: "Nothing here yet", text: "Try another type or check back later.")
                    }
                } else {
                    Loading(text: "Loading titles…")
                }
            }
            .padding(.bottom, VeraSpace.section)
        }
        .screenBackground()
        .navigationTitle(titleText)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: "\(id)|\(stremio.veraCacheViewer ?? "")") {
            state = nil
            session = nil
            guard let target = lane.gridTarget(for: id) else { return }
            let browse = lane.openBrowseSession(for: target.grid)
            session = browse
            for await next in browse.states {
                if Task.isCancelled { break }
                state = next
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: VeraSpace.xs) {
            HStack(spacing: VeraSpace.sm) {
                if let dot = dotColor {
                    Circle()
                        .fill(dot)
                        .frame(width: 10, height: 10)
                        .accessibilityHidden(true)
                }
                Text(titleText)
                    .veraFont(.editorial)
                    .foregroundStyle(Dx.ivory)
                    .accessibilityAddTraits(.isHeader)
            }
            if !subtitleText.isEmpty {
                Text(subtitleText)
                    .veraFont(.small)
                    .foregroundStyle(Dx.secondary)
            }
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.sm)
    }

    private func typeTabs(_ state: BrowseState) -> some View {
        HStack(spacing: VeraSpace.lg) {
            ForEach(state.types, id: \.self) { t in
                let selected = state.grid.type == t
                let label = t == "movie" ? "Films" : t == "series" ? "Series" : "All"
                Button {
                    VeraHaptics.tick()
                    session?.type(t)
                } label: {
                    VStack(spacing: VeraSpace.xs) {
                        Text(label)
                            .veraFont(.control)
                            .foregroundStyle(selected ? Dx.ivory : Dx.muted)
                            .lineLimit(1)
                        Capsule()
                            .fill(selected ? Dx.accent : Color.clear)
                            .frame(height: VeraSize.progress)
                    }
                    .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch)
                    .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.96))
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, VeraSpace.gutter)
    }
}
