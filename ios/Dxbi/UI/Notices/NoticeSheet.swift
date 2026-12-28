import SwiftUI

/**
 * What Vera tells of itself (a new version, what's new in this one), as tall as what it says: Lumi and a headline, a
 * line, what there is to read, then the buttons. Those stay in reach with long notes and the largest text.
 */
struct NoticeSheet<Meta: View, Content: View, Actions: View>: View {
    var symbol: String
    var title: String
    @ViewBuilder var meta: Meta
    @ViewBuilder var content: Content
    @ViewBuilder var actions: Actions

    @Environment(\.dynamicTypeSize) private var textSize
    @State private var head: CGFloat = 96
    @State private var words: CGFloat = 160
    @State private var foot: CGFloat = 80
    @State private var room: CGFloat = 0

    /** At the largest text a small phone has no room left between the headline and the buttons: the headline scrolls too */
    private var tight: Bool { room > 0 && room - head - foot < 200 && words > 120 }
    /** Nor over the buttons: all of it scrolls */
    private var cramped: Bool { tight && room - foot < 200 }

    var body: some View {
        Group {
            if tight {
                VStack(spacing: 0) {
                    ScrollView {
                        VStack(spacing: 0) {
                            header
                            reading
                            if cramped { footer }
                        }
                    }
                    if !cramped { footer }
                }
            } else {
                VStack(spacing: 0) {
                    header
                    ScrollView { reading }.scrollBounceBehavior(.basedOnSize)
                    footer
                }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { room = $0 }
        .toasts()
        // (an iPad's sheet floats: it takes its height from what's on it)
        .presentationSizing(.form.fitted(horizontal: false, vertical: true))
        .presentationDetents([.height(head + words + foot)])
        .presentationDragIndicator(.visible)
        .presentationBackground(Dx.surface)
        .environment(\.inSheet, true)
    }

    private var header: some View {
        let row = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.md)) : AnyLayout(HStackLayout(spacing: VeraSpace.lg))
        return VStack(spacing: VeraSpace.lg) {
            row {
                SmallLumi(symbol: symbol)
                VStack(alignment: .leading, spacing: VeraSpace.sm) {
                    Text(title).veraFont(.editorial).foregroundStyle(Dx.ivory).accessibilityAddTraits(.isHeader)
                    meta
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            Rectangle().fill(Dx.hairline).frame(height: 1)
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.section)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { head = $0 }
    }

    private var reading: some View {
        content
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.lg)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { words = $0 }
    }

    private var footer: some View {
        VStack(spacing: VeraSpace.sm) { actions }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.top, VeraSpace.xs)
            .padding(.bottom, VeraSpace.lg)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { foot = $0 }
    }
}

/** Lumi beside a headline. (LumiMark has one size; lane 7 draws it) */
struct SmallLumi: View {
    var symbol: String
    var body: some View {
        LumiMark(symbol: symbol).scaleEffect(48 / 72).frame(width: 48, height: 48)
    }
}

/** Release notes, as the update offer and What's new show them: grouped categories with compact bullets, or legacy titled items */
struct ReleaseNotes: View {
    var lines: [String]

    private var entries: [WhatsNew.Entry] { WhatsNew.entries(lines) }

    private var spacing: CGFloat {
        if entries.contains(where: { if case .item = $0 { return true }; return false }) { return VeraSpace.lg }
        if entries.contains(where: { if case .heading = $0 { return true }; return false }) { return VeraSpace.sm }
        return VeraSpace.md
    }

    var body: some View {
        VStack(alignment: .leading, spacing: spacing) {
            ForEach(Array(entries.enumerated()), id: \.offset) { index, entry in
                switch entry {
                case .heading(let title):
                    Text(title)
                        .veraFont(.card)
                        .foregroundStyle(Dx.text)
                        .padding(.top, index == 0 ? 0 : VeraSpace.md)
                        .padding(.bottom, VeraSpace.xs)
                        .accessibilityAddTraits(.isHeader)
                case .item(let title, let body):
                    VStack(alignment: .leading, spacing: VeraSpace.xs) {
                        Text(title).veraFont(.card).foregroundStyle(Dx.text)
                        Text(styled(body)).veraFont(.small).foregroundStyle(Dx.secondary)
                    }
                    .accessibilityElement(children: .combine)
                case .bullet(let line):
                    HStack(alignment: .firstTextBaseline, spacing: VeraSpace.sm) {
                        Text("•").foregroundStyle(Dx.muted).accessibilityHidden(true)
                        Text(styled(line)).foregroundStyle(Dx.secondary)
                    }
                    .veraFont(.small)
                }
            }
        }
    }

    /** The notes' **bold**, highlighted in primary ivory to stand out inline */
    private func styled(_ line: String) -> AttributedString {
        guard var attributed = try? AttributedString(markdown: line, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) else {
            return AttributedString(line)
        }
        for run in attributed.runs where run.inlinePresentationIntent?.contains(.stronglyEmphasized) == true {
            attributed[run.range].foregroundColor = Dx.text
        }
        return attributed
    }
}
