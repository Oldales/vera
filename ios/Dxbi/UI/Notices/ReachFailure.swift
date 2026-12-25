import SwiftUI

/**
 * "Couldn't reach your addons" (Android's VeraReachFailure): what happened, what still works, then Try again and a second
 * way on (Downloads, or Play downloaded on a title that's saved). For a screen that has nothing because its sources
 * failed: Home, typed Search, a title page. Those say it in their own [text]; the watch party in its own [title] too.
 * It goes in a ScrollView: at the largest text it is taller than a phone.
 */
struct ReachFailure: View {
    struct Second {
        var label = "Downloads"
        var icon = "arrow.down.circle"
        var action: () -> Void
    }

    var title = "Couldn't reach your addons"
    var text: String
    var second: Second?
    var retry: () -> Void

    var body: some View {
        EmptyState(symbol: "wifi.slash", title: title, text: text) {
            // (side by side while both fit, as on Android)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: VeraSpace.md) { buttons(wide: false) }
                VStack(spacing: VeraSpace.sm) { buttons(wide: true) }
            }
        }
    }

    @ViewBuilder
    private func buttons(wide: Bool) -> some View {
        VeraButton(label: "Try again", icon: "arrow.clockwise", kind: .primary, wide: wide, action: retry)
        if let second { VeraButton(label: second.label, icon: second.icon, wide: wide, action: second.action) }
    }
}
