import SwiftUI

/** Another list for the grid behind it: the spotlights, then every mood (Android's Browse sheet) */
struct SearchListSheet: View {
    @Environment(\.dismiss) private var dismiss
    var lane: SearchLane
    /** The name of the list that is on */
    var shown: String
    var onPick: (SearchLane.GridTarget) -> Void

    @State private var height: CGFloat?

    var body: some View {
        VeraSheet(title: "Browse", detents: [.large], contentHeight: height) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if !lane.spotlights.isEmpty { spotlights }
                    if !lane.moods.isEmpty { moods }
                }
                .padding(.bottom, VeraSpace.xl)
            }
            .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { _, now in
                if now > 0, abs(now - (height ?? 0)) >= 2 { height = ceil(now) }
            }
        }
    }

    @ViewBuilder
    private var spotlights: some View {
        head("Spotlight")
        ForEach(lane.spotlights) { spot in
            row(id: "spot:" + spot.id, name: spot.name, line: spot.line, first: spot.id == lane.spotlights.first?.id) {
                Circle()
                    .fill(spot.darkTint)
                    .overlay { Circle().fill(spot.tint).frame(width: 10, height: 10) }
                    .accessibilityHidden(true)
            }
        }
    }

    @ViewBuilder
    private var moods: some View {
        head("Moods")
        ForEach(lane.moods) { mood in
            row(id: mood.id, name: mood.name, line: mood.displayLine, first: mood.id == lane.moods.first?.id) {
                SearchMoodDisc(lane: lane, mood: mood)
            }
        }
    }

    private func head(_ text: String) -> some View {
        SectionTitle(text)
            .accessibilityAddTraits(.isHeader)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.top, VeraSpace.lg)
            .padding(.bottom, VeraSpace.xs)
    }

    private func row<Lead: View>(id: String, name: String, line: String, first: Bool, @ViewBuilder lead: () -> Lead) -> some View {
        let on: Bool = name == shown
        let mark: Lead = lead()
        return Button {
            VeraHaptics.tick()
            pick(id, on)
        } label: {
            SearchHomeRow(title: name, subtitle: line, rule: !first) {
                mark
            } end: {
                Image(systemName: "checkmark")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Dx.accent)
                    .opacity(on ? 1 : 0)
                    .accessibilityHidden(true)
            }
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func pick(_ id: String, _ on: Bool) {
        if !on, let next = lane.gridTarget(for: id) { onPick(next) }
        dismiss()
    }
}
