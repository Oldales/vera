import SwiftUI

/** Report a problem: what went wrong, a look at all of what would be sent, then its code (as on Android) */
struct ReportView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var textSize
    @FocusState private var typing: Bool
    @State private var text = ""
    @State private var busy = false
    @State private var code: String?
    /** What would be sent, as the page has it */
    @State private var preview: JSON?
    /** This report's draft: previewing it again after Edit note keeps it */
    @State private var draft = ""
    @State private var problem: String?

    /** The longest note the page takes */
    private static let longest = 1500

    private enum Step { case writing, preview, sent }
    private var step: Step { code != nil ? .sent : preview != nil ? .preview : .writing }
    /** A step's words come in once the last step's are gone: faded together they'd be on top of each other */
    private static let swap = AnyTransition.asymmetric(insertion: .opacity, removal: .identity)
    /** Large text and a keyboard leave no room for pinned buttons: they're under the note then */
    private var crowded: Bool { typing && textSize.isAccessibilitySize }

    var body: some View {
        Group {
            if let code { sent(code).transition(Self.swap) } else { report.transition(Self.swap) }
        }
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui)), value: step)
        .screenBackground()
        .navigationTitle(step == .preview ? "Preview report" : "Report a problem")
        .navigationBarTitleDisplayMode(.inline)
        // (gone back while it's sent, nobody would see its code, or that it failed)
        .navigationBarBackButtonHidden(busy && preview != nil)
    }

    private var report: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: VeraSpace.md) {
                if let preview {
                    VStack(alignment: .leading, spacing: VeraSpace.md) { sending(preview) }.transition(Self.swap)
                } else {
                    VStack(alignment: .leading, spacing: VeraSpace.md) { note }.transition(Self.swap)
                }
                if crowded { buttons }
            }
            .frame(maxWidth: 640, alignment: .leading)
            .frame(maxWidth: .infinity)
            .padding(VeraSpace.gutter)
        }
        .scrollDismissesKeyboard(.interactively)
        // (what is sent can be long: the buttons stay in reach, and why it failed is beside them)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !crowded { foot(buttons) }
        }
    }

    /** Buttons that stay at the foot, over what scrolls */
    private func foot(_ buttons: some View) -> some View {
        buttons
            .frame(maxWidth: 640)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.md)
            .frame(maxWidth: .infinity)
            .background(Dx.ground)
    }

    private var buttons: some View {
        VStack(spacing: VeraSpace.sm) {
            if let problem { Text(problem).veraFont(.small).foregroundStyle(Dx.danger).frame(maxWidth: .infinity, alignment: .leading) }
            VeraButton(label: busy ? "Working…" : preview == nil ? "Preview" : "Send report", kind: .primary, wide: true) { go() }
                // (its words change at once: they'd fade over each other)
                .contentTransition(.identity)
            if preview != nil {
                VeraButton(label: "Edit note", wide: true) {
                    preview = nil
                    problem = nil
                    typing = true
                }
            }
        }
        .disabled(busy)
        // (the first would slide up from over the second)
        .transaction(value: step) { $0.animation = nil }
    }

    @ViewBuilder
    private var note: some View {
        Text("What went wrong, and what were you doing?").veraFont(.small).foregroundStyle(Dx.secondary).accessibilityHidden(true)
        ZStack(alignment: .topLeading) {
            // (the field's own prompt is cut, and drops from its place, once large text takes it past a few lines)
            if text.isEmpty {
                Text("The calendar is empty, though shows I follow are airing").foregroundStyle(Dx.quiet).accessibilityHidden(true).allowsHitTesting(false)
            }
            TextField("What went wrong", text: $text, prompt: Text(verbatim: ""), axis: .vertical)
                .lineLimit(5...12)
                .focused($typing)
                .disabled(busy)
                .accessibilityLabel("What went wrong, and what were you doing?")
                .onChange(of: text) { _, now in if now.count > Self.longest { text = String(now.prefix(Self.longest)) } }
        }
        .padding(.vertical, VeraSpace.md)
        .veraField()
        Text("Don't include passwords or keys. Sent to your configured sync server if remote logging is enabled.").veraFont(.meta).foregroundStyle(Dx.muted)
    }

    @ViewBuilder
    private func sending(_ preview: JSON) -> some View {
        SectionTitle("Note to send").accessibilityAddTraits(.isHeader)
        Text(preview.text("note") ?? "(empty)").foregroundStyle(Dx.text).frame(maxWidth: .infinity, alignment: .leading)
        SectionTitle("Also sent").accessibilityAddTraits(.isHeader).padding(.top, VeraSpace.sm)
        Text(preview.string("context"))
            .veraFont(.meta)
            .foregroundStyle(Dx.secondary)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(VeraSpace.md)
            .background(Dx.surface, in: .rect(cornerRadius: VeraRadius.control))
            .overlay(RoundedRectangle(cornerRadius: VeraRadius.control).strokeBorder(Dx.hairline))
    }

    private func sent(_ code: String) -> some View {
        // (large text would push the buttons under the tab bar)
        let pinned = textSize.isAccessibilitySize
        return ScrollView {
            EmptyState(symbol: "checkmark", title: "Report sent", text: "Thanks! Your report code is \(code). Sent to your configured sync server with the details of what happened.") {
                if !pinned { sentButtons(code) }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { if pinned { foot(sentButtons(code)) } }
    }

    private func sentButtons(_ code: String) -> some View {
        VStack(spacing: VeraSpace.sm) {
            VeraButton(label: "Copy the code", icon: "doc.on.doc", wide: true) {
                UIPasteboard.general.string = code
                stremio.show("Code copied")
            }
            VeraButton(label: "Done", kind: .primary, wide: true) { dismiss() }
        }
    }

    /** Preview, then send what was previewed */
    private func go() {
        typing = false
        busy = true
        problem = nil
        let text = String(text.prefix(Self.longest))
        Task {
            if let shown = preview {
                switch await stremio.report(text, draftId: shown.string("draftId")) {
                case .success(let got):
                    code = got
                    say("Report sent")
                case .failure(let failure): fail(failure.message)
                }
            } else {
                // (why it couldn't, as the page says it: "Sign in to Stremio…")
                let got = await stremio.veraReportPreview(text, draftId: draft)
                if let got, got.text("failed") == nil {
                    preview = got
                    draft = got.string("draftId")
                    say("Preview report")
                } else {
                    fail(got?.text("failed") ?? "Couldn't preview the report.")
                }
            }
            busy = false
        }
    }

    private func fail(_ why: String) {
        problem = why
        say(why)
    }

    /** VoiceOver isn't told that the page's words changed */
    private func say(_ words: String) { UIAccessibility.post(notification: .announcement, argument: words) }
}
