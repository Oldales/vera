import SwiftUI

extension View {
    /** A new release, offered once; it [waits] while What's new is open. Also where Check for updates (Updates.ask) shows one */
    func updateOffer(_ update: Binding<Updates.Release?>, waits: Bool) -> some View { modifier(UpdateOffer(update: update, waits: waits)) }
}

private struct UpdateOffer: ViewModifier {
    @Binding var update: Updates.Release?
    var waits: Bool

    func body(content: Content) -> some View {
        content
            .onChange(of: Updates.desk.asked?.version) { _, version in
                guard version != nil else { return }
                update = Updates.desk.asked
                Updates.desk.asked = nil
            }
            .sheet(item: Binding(get: { waits ? nil : update }, set: { if $0 == nil { update = nil } })) { UpdateView(release: $0) }
    }
}

/** A new version: from which to which, how big, what's new in it. iOS lets no app install one, so its page opens in the browser */
struct UpdateView: View {
    var release: Updates.Release
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var textSize
    /** The browser didn't open */
    @State private var stuck = false

    var body: some View {
        NoticeSheet(symbol: "arrow.down.circle", title: "Vera \(release.version) is ready") {
            let row = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.xs)) : AnyLayout(HStackLayout(spacing: VeraSpace.sm))
            row {
                let shape = RoundedRectangle(cornerRadius: VeraRadius.small)
                Text("\(Page.version) → \(release.version)")
                    .foregroundStyle(Dx.secondary)
                    .padding(.horizontal, VeraSpace.sm)
                    .padding(.vertical, VeraSpace.xs)
                    .background(Dx.raised, in: shape)
                    .overlay(shape.strokeBorder(Dx.border))
                    .accessibilityLabel("From \(Page.version) to \(release.version)")
                let size = Updates.sizeText(release.size)
                if !size.isEmpty { Text(size).foregroundStyle(Dx.muted) }
            }
            .veraFont(.meta)
        } content: {
            VStack(alignment: .leading, spacing: VeraSpace.lg) {
                let lines = WhatsNew.lines(release.notes)
                if lines.isEmpty {
                    Text("Includes the latest fixes and improvements.").veraFont(.small).foregroundStyle(Dx.secondary)
                } else {
                    let hasHeadings = lines.contains { $0.hasPrefix("#### ") }
                    if !hasHeadings {
                        Text("What's new").veraFont(.header).foregroundStyle(Dx.text).accessibilityAddTraits(.isHeader)
                    }
                    ReleaseNotes(lines: lines)
                }
                Text("The release page opens in your browser. Install the new file there the way you installed Vera.").veraFont(.meta).foregroundStyle(Dx.muted)
            }
        } actions: {
            if stuck {
                Text("The release page didn't open. Try again, or find it at github.com/\(Updates.repo).")
                    .veraFont(.small).foregroundStyle(Dx.danger).frame(maxWidth: .infinity, alignment: .leading)
            }
            VeraButton(label: "Open the release page", icon: "arrow.up.forward.square", kind: .primary, wide: true) { open() }
            VeraButton(label: "Not now", wide: true) { dismiss() }
            Button {
                VeraHaptics.tick()
                Updates.skip(release)
                dismiss()
            } label: {
                Text("Skip this version").veraFont(.label).foregroundStyle(Dx.muted).frame(maxWidth: .infinity, minHeight: VeraSize.touch).contentShape(.rect)
            }
            .buttonStyle(VeraPressStyle())
        }
    }

    private func open() {
        UIApplication.shared.open(release.page) { opened in
            stuck = !opened
            if opened { dismiss() } else { UIAccessibility.post(notification: .announcement, argument: "The release page didn't open.") }
        }
    }
}
