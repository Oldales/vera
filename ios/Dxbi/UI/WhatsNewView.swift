import SwiftUI

extension WhatsNew {
    private static let seenKey = "vera.whatsNew.seen"

    /**
     * This version's notes if they're due now, else nil (and this version counts as seen). Asked once as the app
     * starts, before the first update check: that check is also how an iPhone that already had Vera is known.
     */
    @MainActor
    static func pending() -> News? {
        guard let current = order(Page.version) else { return nil }
        let defaults = UserDefaults.standard
        let seen = defaults.object(forKey: seenKey) as? Int
        let wasHere = defaults.double(forKey: "vera.lastCheck") != 0 || defaults.string(forKey: "update.skipped") != nil
        let body = Bundle.main.url(forResource: "whats-new", withExtension: "md").flatMap { try? String(contentsOf: $0, encoding: .utf8) }
        assert(body != nil, "whats-new.md is missing from the app")
        let lines = Self.lines(Updates.releaseNotes(from: body))
        let step = Self.step(seen: seen, current: current, wasHere: wasHere, hasNotes: !lines.isEmpty)
        if step.shows { return News(version: Page.version, lines: lines) }
        defaults.set(step.newest, forKey: seenKey)
        return nil
    }

    /** The sheet is on screen: this version's notes are done with */
    @MainActor
    static func shown() {
        guard let current = order(Page.version) else { return }
        let defaults = UserDefaults.standard
        defaults.set(max(defaults.object(forKey: seenKey) as? Int ?? current, current), forKey: seenKey)
    }
}

/** Shows the notes once `quiet` has held for a moment: one screen can close just before the next opens */
struct WhatsNewSheet: ViewModifier {
    var quiet: Bool
    @Binding var news: WhatsNew.News?
    @State private var waiting: WhatsNew.News?
    @State private var asked = false

    func body(content: Content) -> some View {
        content
            .onAppear {
                guard !asked else { return }
                asked = true
                waiting = WhatsNew.pending()
            }
            .task(id: quiet && waiting != nil) {
                guard quiet, waiting != nil else { return }
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled else { return }
                news = waiting
                waiting = nil
            }
            .sheet(item: $news) { WhatsNewView(news: $0) }
    }
}

struct WhatsNewView: View {
    var news: WhatsNew.News
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("What's new in Vera \(news.version)")
                .font(.title2.bold())
                .accessibilityAddTraits(.isHeader)
                .padding(.horizontal, 24)
                .padding(.top, 32)
                .padding(.bottom, 16)
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    ForEach(Array(news.lines.enumerated()), id: \.offset) { _, line in
                        if let item = WhatsNew.splitItem(line) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(item.title)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .fixedSize(horizontal: false, vertical: true)
                                Text(styled(item.body))
                                    .foregroundStyle(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        } else {
                            HStack(alignment: .firstTextBaseline, spacing: 10) {
                                Text("•").foregroundStyle(Dx.muted).accessibilityHidden(true)
                                Text(styled(line)).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
                .font(.subheadline)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 24)
                .padding(.bottom, 16)
            }
            Button { dismiss() } label: { Text("Got it").frame(maxWidth: .infinity) }
                .controlSize(.large)
                .dxGlassButton()
                .padding(.horizontal, 24)
                .padding(.vertical, 16)
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .onAppear { WhatsNew.shown() }
    }

    /** The notes' **bold** */
    private func styled(_ line: String) -> AttributedString {
        (try? AttributedString(markdown: line, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(line)
    }
}
