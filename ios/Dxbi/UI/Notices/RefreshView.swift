import SwiftUI
import UIKit

/**
 * "Vera works until Thursday": by itself once when Vera runs out within two days, and once ever to offer reminders; also
 * from a reminder and from Profile's row. It waits its turn like What's new: [clear] when nothing else is on screen
 */
struct RefreshSheet: ViewModifier {
    var clear: Bool
    @Environment(Stremio.self) private var stremio
    @Environment(\.scenePhase) private var phase
    @State private var open = false
    /** Times Vera came to the front: the date may be near by the next */
    @State private var turns = 0
    private let reminder = RefreshReminder.shared

    private struct Turn: Equatable {
        var clear: Bool
        var asked: Bool
        var turns: Int
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: phase, initial: true) { _, now in
                // (a sheet that never got its turn doesn't come up by surprise the next time)
                if now == .background { reminder.asked = false }
                guard now == .active else { return }
                turns += 1
                Task { await reminder.freshen() }
            }
            .task(id: Turn(clear: clear, asked: reminder.asked, turns: turns)) {
                // (asked for while it's open: that's this one)
                if open { reminder.asked = false }
                guard clear, !open, wanted else { return }
                // (What's new and a new version go first)
                if !reminder.asked { try? await Task.sleep(for: .seconds(3)) }
                while !Task.isCancelled, !Updates.bare { try? await Task.sleep(for: .seconds(0.5)) }
                // (opened from a reminder, Vera may not know yet whether iOS allows them: the buttons go by that)
                await reminder.freshen()
                guard !Task.isCancelled, wanted else { return }
                open = true
                reminder.asked = false
            }
            .sheet(isPresented: $open) { RefreshView() }
    }

    /** A kids profile only gets it from a reminder */
    private var wanted: Bool {
        reminder.signing != nil && (reminder.asked || (stremio.viewer?.kids != true && reminder.notice() != .none))
    }
}

struct RefreshView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var textSize
    /** Neither SideStore nor AltStore opened */
    @State private var stuck = false
    private let reminder = RefreshReminder.shared

    var body: some View {
        if let signing = reminder.signing { sheet(signing) }
    }

    private func sheet(_ signing: Signing) -> some View {
        let now = Date()
        let day = RefreshRules.dayText(signing.expires, now: now)
        return NoticeSheet(symbol: "calendar.badge.clock", title: reminder.soon ? "Refresh Vera before \(day)" : "Vera works until \(day)") {
            let row = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.xs)) : AnyLayout(HStackLayout(spacing: VeraSpace.sm))
            row {
                Text(signing.expires.formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated).hour().minute())).foregroundStyle(Dx.secondary)
                Text(RefreshRules.leftText(signing.expires.timeIntervalSince(now))).foregroundStyle(reminder.soon ? Dx.warn : Dx.muted)
            }
            .veraFont(.meta)
        } content: {
            VStack(alignment: .leading, spacing: VeraSpace.lg) {
                Text("Apple signs an app installed this way for \(signing.days) days at a time. After that it won't open until you refresh it.")
                    .veraFont(.small).foregroundStyle(Dx.secondary)
                VStack(alignment: .leading, spacing: VeraSpace.md) {
                    Text("How to refresh").veraFont(.header).foregroundStyle(Dx.text).accessibilityAddTraits(.isHeader)
                    step(1, "Connect to Wi-Fi and turn on SideStore's VPN.")
                    step(2, "In SideStore, open My Apps and tap Refresh All.")
                    step(3, "Check the days beside Vera and SideStore. If SideStore runs out, you need a computer again.")
                }
                if reminder.wanted, reminder.permission == .denied {
                    Text("Notifications are off for Vera, so it can't remind you. Turn them on in iOS Settings.").veraFont(.small).foregroundStyle(Dx.warn)
                } else if reminder.on {
                    Text("Vera will notify you the day before, and again a few hours before.").veraFont(.small).foregroundStyle(Dx.muted)
                }
            }
        } actions: {
            if stuck {
                Text("SideStore didn't open. Open the app you installed Vera with.")
                    .veraFont(.small).foregroundStyle(Dx.danger).frame(maxWidth: .infinity, alignment: .leading)
            }
            // (one button stands out: the refresh when it's time for it, before that the reminders)
            if reminder.soon { refresh(first: true) }
            if reminder.wanted, reminder.permission == .denied {
                VeraButton(label: "Open iOS Settings", kind: reminder.soon ? .secondary : .primary, wide: true) { openSettings() }
            } else if !reminder.on {
                VeraButton(label: "Remind me in time", icon: "bell", kind: reminder.soon ? .secondary : .primary, wide: true) { Task { await reminder.turnOn() } }
            }
            if !reminder.soon { refresh(first: false) }
            VeraButton(label: reminder.on ? "Done" : "Not now", wide: true) { dismiss() }
            if reminder.on {
                Button {
                    VeraHaptics.tick()
                    reminder.turnOff()
                } label: {
                    Text("Turn off reminders").veraFont(.label).foregroundStyle(Dx.muted).frame(maxWidth: .infinity, minHeight: VeraSize.touch).contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle())
            }
        }
        .onAppear { reminder.shown() }
    }

    private func step(_ number: Int, _ words: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: VeraSpace.sm) {
            Text("\(number).").foregroundStyle(Dx.muted)
            Text(words).foregroundStyle(Dx.secondary)
        }
        .veraFont(.small)
        .accessibilityElement(children: .combine)
    }

    private func refresh(first: Bool) -> some View {
        VeraButton(label: "Open SideStore", icon: "arrow.up.forward.square", kind: first ? .primary : .secondary, wide: true) { openStore(["sidestore://", "altstore://"]) }
    }

    /** The first of [stores] that is on this iPhone */
    private func openStore(_ stores: [String]) {
        guard let next = stores.first.flatMap(URL.init(string:)) else {
            stuck = true
            UIAccessibility.post(notification: .announcement, argument: "SideStore didn't open.")
            return
        }
        UIApplication.shared.open(next) { opened in
            if opened { dismiss() } else { openStore(Array(stores.dropFirst())) }
        }
    }

    private func openSettings() {
        guard let page = URL(string: UIApplication.openNotificationSettingsURLString) else { return }
        UIApplication.shared.open(page)
    }
}
