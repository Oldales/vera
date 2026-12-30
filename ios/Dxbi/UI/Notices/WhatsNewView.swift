import SwiftUI

extension WhatsNew {
    private static var seenKey: String { Updates.isBeta ? "vera.whatsNew.seenBeta" : "vera.whatsNew.seen" }

    /**
     * This version's notes if they're due now, else nil (and this version counts as seen). Asked once as the app
     * starts, before the first update check: that check is also how an iPhone that already had Vera is known.
     */
    @MainActor
    static func pending() -> News? {
        #if DEBUG && targetEnvironment(simulator)
        // (a test's made-up notes: ios/Tests/Fixtures/whats-new.json)
        if let made = VeraFixture.current?.answer("dx", ["method": "vera.whatsNew"]) as? JSON {
            return News(version: made.string("version"), lines: lines(Updates.releaseNotes(from: made.string("notes"))))
        }
        #endif
        guard let current = order(Page.version, includeBetaBuild: Updates.isBeta) else { return nil }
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
        guard let current = order(Page.version, includeBetaBuild: Updates.isBeta) else { return }
        let defaults = UserDefaults.standard
        defaults.set(max(defaults.object(forKey: seenKey) as? Int ?? current, current), forKey: seenKey)
    }
}

/**
 * Shows the notes once `quiet` has held for a moment: one screen can close just before the next opens. It also tells
 * Updates when a new release may be offered: never over something else, and after these notes. (Not on the welcome screen:
 * the notes only come once someone is in, and who can't get in needs the release)
 */
struct WhatsNewSheet: ViewModifier {
    var quiet: Bool
    @Binding var news: WhatsNew.News?
    @Environment(Stremio.self) private var stremio
    @State private var waiting: WhatsNew.News?
    @State private var asked = false

    /** Stremio's page should have started long ago */
    @State private var late = false

    /** The welcome screen, where someone who can't sign in may need the new release most: also when Stremio doesn't start */
    private var welcome: Bool { (stremio.ready || late) && stremio.account?.signedIn != true && !stremio.guest }

    /** One screen can close just before the next opens, in seconds */
    private static var moment: TimeInterval {
        #if DEBUG && targetEnvironment(simulator)
        if let longer = VeraFixture.current?.answer("dx", ["method": "vera.noticeWait"]) as? NSNumber { return longer.doubleValue }
        #endif
        return 1
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: news == nil && (welcome || (quiet && waiting == nil)), initial: true) { _, clear in Updates.desk.clear = clear }
            .onAppear {
                guard !asked else { return }
                asked = true
                waiting = WhatsNew.pending()
            }
            .task(id: stremio.ready) {
                late = false
                guard !stremio.ready else { return }
                try? await Task.sleep(for: .seconds(15))
                if !Task.isCancelled { late = true }
            }
            .task(id: quiet && waiting != nil) {
                guard quiet, waiting != nil else { return }
                try? await Task.sleep(for: .seconds(Self.moment))
                // (someone was quicker, and opened a sheet: after that one)
                while !Task.isCancelled, !Updates.bare { try? await Task.sleep(for: .seconds(0.5)) }
                guard !Task.isCancelled else { return }
                news = waiting
                waiting = nil
            }
            .sheet(item: $news) { WhatsNewView(news: $0) }
    }
}

/** This version's notes, once, on the first open after an update */
struct WhatsNewView: View {
    var news: WhatsNew.News
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NoticeSheet(symbol: "sparkles", title: "What's new in Vera \(news.version)") {
        } content: {
            ReleaseNotes(lines: news.lines)
        } actions: {
            VeraButton(label: "Got it", kind: .primary, wide: true) { dismiss() }
        }
        .onAppear { WhatsNew.shown() }
    }
}
