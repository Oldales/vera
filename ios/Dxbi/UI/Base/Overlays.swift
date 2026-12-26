import SwiftUI
import UIKit

// What comes over a screen: sheets, hold menus, the message at the foot, and what stands in for a page with nothing on it.

/**
 * iPad sheet sizing: standard form width (~540 pt), with height taken from the measured content up to a page sheet's
 * height (so short sheets hug their content and tall ones like a full Watch party use the screen's room before scrolling).
 * Before content measures, returns .form so a sheet never collapses to its navigation bar.
 */
private struct VeraSheetSizing: PresentationSizing, Equatable {
    var height: CGFloat?

    func proposedSize(for root: PresentationSizingRoot, context: PresentationSizingContext) -> ProposedViewSize {
        let form = FormPresentationSizing.form.proposedSize(for: root, context: context)
        guard let height, height > 0 else { return form }
        let page = PagePresentationSizing.page.proposedSize(for: root, context: context)
        let cap = page.height ?? form.height
        let fitted = cap.map { min(height, $0) } ?? height
        return ProposedViewSize(width: form.width ?? 540, height: fitted)
    }
}

/**
 * A sheet: its title and a short line under it in the bar, on Vera's surface, with Apple's handle. It closes with a swipe,
 * and with Done unless it has its own way out ([done] false).
 */
struct VeraSheet<Content: View>: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var title: String
    var meta: String?
    var detents: Set<PresentationDetent> = [.medium, .large]
    var done = true
    /** Content's measured height when the caller scrolls its own ScrollView; VeraList reports its own automatically */
    var contentHeight: CGFloat?
    @ViewBuilder var content: Content

    @State private var measured: CGFloat = 0

    // (a form sheet on iPad has compact horizontalSizeClass inside its environment, so check the idiom)
    private var pad: Bool { UIDevice.current.userInterfaceIdiom == .pad }
    /** Measured height on iPad (bar + content), with room for a toast and capped past any screen so long lists don't jitter */
    private var fitHeight: CGFloat? {
        let raw = contentHeight ?? measured
        guard raw > 0 else { return nil }
        return max(min(ceil(raw), 1600) + VeraSize.bar + VeraSpace.xl, 340)
    }

    var body: some View {
        NavigationStack {
            content
                .background(Dx.surface.ignoresSafeArea())
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .principal) {
                        VStack(spacing: 0) {
                            Text(title).veraFont(.header).foregroundStyle(Dx.ivory).lineLimit(1).accessibilityAddTraits(.isHeader)
                            if let meta, !meta.isEmpty { Text(meta).veraFont(.meta).foregroundStyle(Dx.muted).lineLimit(1) }
                        }
                    }
                    if done {
                        ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() } }
                    }
                }
        }
        // (the screen's own message is behind the sheet)
        .toasts()
        .presentationSizing(VeraSheetSizing(height: pad ? fitHeight : nil))
        .presentationDetents(pad ? (fitHeight.map { [.height($0)] } ?? [.large]) : detents)
        .presentationDragIndicator(.visible)
        .presentationBackground(Dx.surface)
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui)), value: pad ? fitHeight : nil)
        .environment(\.inSheet, true)
        .environment(\.veraSheetMeasure, { height in
            guard height > 0 else { return }
            let rounded = ceil(height)
            if abs(rounded - measured) >= 2 { measured = rounded }
        })
    }
}

extension View {
    /**
     * Held, this lifts where it is and shows Apple's own menu: what it is and a short line about it ("Film · 2003") at the
     * top, then [actions]. A Divider goes only between groups.
     */
    func holdMenu<Actions: View>(_ title: String, meta: String = "", @ViewBuilder actions: @escaping () -> Actions) -> some View {
        contextMenu {
            Section([title, meta].filter { !$0.isEmpty }.joined(separator: "\n")) { actions() }
        }
    }
}

/** A line at the foot of the screen. With [undo], what was just done can be taken back while it shows */
struct Toast: Identifiable {
    let id = UUID()
    var text: String
    var undo: (@MainActor () -> Void)?
    /** Longer when there's something to press */
    var seconds: Double { undo == nil ? 4 : 6 }
}

private struct ToastBar: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var toast: Toast
    var close: () -> Void

    var body: some View {
        // (at the largest text sizes Undo goes under the words, which would break in the middle beside it)
        let row = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(spacing: VeraSpace.md))
        row {
            Text(toast.text).veraFont(.small).foregroundStyle(Dx.text).frame(maxWidth: .infinity, alignment: .leading)
            if let undo = toast.undo {
                Button {
                    VeraHaptics.tick()
                    close()
                    undo()
                } label: {
                    Text("Undo").veraFont(.control).foregroundStyle(Dx.ivory).frame(minHeight: VeraSize.touch).padding(.horizontal, textSize.isAccessibilitySize ? 0 : VeraSpace.sm).contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle())
            }
        }
        .padding(.leading, VeraSpace.lg)
        .padding(.trailing, toast.undo == nil ? VeraSpace.lg : VeraSpace.sm)
        .padding(.vertical, toast.undo == nil ? VeraSpace.md + VeraSpace.hair : VeraSpace.xs)
        .background(Dx.raised, in: .rect(cornerRadius: VeraRadius.control))
        .overlay(RoundedRectangle(cornerRadius: VeraRadius.control).strokeBorder(Dx.border))
        .frame(maxWidth: 480)
        .padding(.horizontal, VeraSpace.lg)
        .padding(.bottom, VeraSpace.sm)
        .onTapGesture { if toast.undo == nil { close() } }
        .accessibilityElement(children: .contain)
    }
}

private struct Toasts: ViewModifier {
    @Environment(Stremio.self) private var stremio
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .overlay(alignment: .bottom) {
                if let toast = stremio.toast {
                    ToastBar(toast: toast) { stremio.toast = nil }
                        .id(toast.id)
                        .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: VeraSpace.lg)))
                }
            }
            .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: stremio.toast?.id)
    }
}

extension View {
    /** Where Stremio.show's messages come: at this screen's foot, above the tab bar. Every tab and VeraSheet has it */
    func toasts() -> some View { modifier(Toasts()) }
}

/** A page with nothing on it: what belongs here, one line on how, and at most two buttons */
struct EmptyState<Actions: View>: View {
    var symbol: String
    var title: String
    var text: String
    @ViewBuilder var actions: Actions

    var body: some View {
        VStack(spacing: VeraSpace.sm) {
            LumiMark(symbol: symbol).padding(.bottom, VeraSpace.sm)
            Text(title).veraFont(.editorial).foregroundStyle(Dx.ivory).accessibilityAddTraits(.isHeader)
            Text(text).foregroundStyle(Dx.secondary)
            VStack(spacing: VeraSpace.sm) { actions }.padding(.top, VeraSpace.lg)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: 340)
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.vertical, VeraSpace.xxxl + VeraSpace.lg)
        .frame(maxWidth: .infinity)
    }
}

extension EmptyState where Actions == EmptyView {
    init(symbol: String, title: String, text: String) { self.init(symbol: symbol, title: title, text: text) { EmptyView() } }
}
