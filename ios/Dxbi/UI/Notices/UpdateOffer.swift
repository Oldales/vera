import SwiftUI

extension View {
    /** A new release, offered once; it [waits] while What's new is open */
    func updateOffer(_ update: Binding<Updates.Release?>, waits: Bool) -> some View { modifier(UpdateOffer(update: update, waits: waits)) }
}

private struct UpdateOffer: ViewModifier {
    @Binding var update: Updates.Release?
    var waits: Bool

    func body(content: Content) -> some View {
        content.alert("Update available", isPresented: Binding(get: { update != nil && !waits }, set: { if !$0 { update = nil } }), presenting: update) { release in
            Button("Open the Release") { UIApplication.shared.open(release.page) }
            Button("Skip This Version") { Updates.skip(release) }
            Button("Not Now", role: .cancel) {}
        } message: { release in
            if let notes = release.notes {
                Text("\(Page.version) → \(release.version)\n\n\(WhatsNew.plainAlertText(notes))")
            } else {
                Text("\(Page.version) → \(update?.version ?? "")")
            }
        }
    }
}
