import SwiftUI
import UIKit

/**
 * Vera's type (DESIGN.md section 4): Bricolage Grotesque for titles, Inter for everything else. Each style grows with the
 * phone's text size. `.veraFont(.meta)` on a view sets the font, its tracking and its line height.
 */
enum VeraType: CaseIterable {
    /** A title with no logo, over its own art */
    case hero
    /** A screen's own name */
    case screen
    /** An empty page's headline, a sheet's big title */
    case editorial
    case sheet
    /** A row's title */
    case header
    /** An episode, a card, a setting's name */
    case card
    case body
    case small
    /** Buttons, tabs */
    case control
    /** Chips, small actions */
    case label
    /** 2003 · 2h 5m */
    case meta
    /** 4K, HDR: badges only */
    case micro

    private struct Spec {
        var font: String
        var size: CGFloat
        /** The height of a line, as a share of its size */
        var line: CGFloat
        /** As a share of its size */
        var tracking: CGFloat
        var grows: Font.TextStyle
    }

    private var spec: Spec {
        switch self {
        case .hero: Spec(font: "BricolageGrotesque-Bold", size: 34, line: 1.08, tracking: -0.025, grows: .largeTitle)
        case .screen: Spec(font: "BricolageGrotesque-Bold", size: 28, line: 1.18, tracking: -0.025, grows: .title)
        case .editorial: Spec(font: "BricolageGrotesque-Bold", size: 22, line: 1.18, tracking: -0.02, grows: .title2)
        case .sheet: Spec(font: "BricolageGrotesque-SemiBold", size: 20, line: 1.25, tracking: -0.015, grows: .title3)
        case .header: Spec(font: "BricolageGrotesque-SemiBold", size: 17, line: 1.25, tracking: -0.01, grows: .headline)
        case .card: Spec(font: "BricolageGrotesque-SemiBold", size: 15, line: 1.3, tracking: -0.01, grows: .headline)
        case .body: Spec(font: "Inter-Regular", size: 15, line: 1.47, tracking: 0, grows: .body)
        case .small: Spec(font: "Inter-Regular", size: 14, line: 1.5, tracking: 0, grows: .subheadline)
        case .control: Spec(font: "Inter-SemiBold", size: 15, line: 1.21, tracking: 0, grows: .callout)
        case .label: Spec(font: "Inter-SemiBold", size: 13, line: 1.21, tracking: 0, grows: .footnote)
        case .meta: Spec(font: "Inter-Medium", size: 12, line: 1.35, tracking: 0, grows: .caption)
        case .micro: Spec(font: "Inter-SemiBold", size: 11, line: 1.25, tracking: 0.05, grows: .caption2)
        }
    }

    var name: String { spec.font }
    var size: CGFloat { spec.size }
    var tracking: CGFloat { tracking(at: spec.size) }
    var grows: Font.TextStyle { spec.grows }
    /** Between two lines, over the height the font has by itself (Bricolage 1.2, Inter 1.21) */
    var lineSpacing: CGFloat { lineSpacing(at: spec.size) }

    func tracking(at size: CGFloat) -> CGFloat { spec.tracking * size }
    func lineSpacing(at size: CGFloat) -> CGFloat { max(spec.line - (spec.font.hasPrefix("Inter") ? 1.21 : 1.2), 0) * size }

    /** In the small styles every digit is as wide as the next, so a count or a time never jitters (as on Android) */
    var font: Font {
        let font = Font.custom(spec.font, size: spec.size, relativeTo: spec.grows)
        switch self {
        case .label, .meta, .micro: return font.monospacedDigit()
        default: return font
        }
    }

    /** For UIKit's bars, which don't grow */
    func uiFont(_ size: CGFloat? = nil) -> UIFont {
        UIFont(name: spec.font, size: size ?? spec.size) ?? .systemFont(ofSize: size ?? spec.size, weight: .semibold)
    }
}

private struct VeraFont: ViewModifier {
    var type: VeraType
    @ScaledMetric private var lineSpacing: CGFloat

    init(type: VeraType) {
        self.type = type
        _lineSpacing = ScaledMetric(wrappedValue: type.lineSpacing, relativeTo: type.grows)
    }

    func body(content: Content) -> some View {
        content.font(type.font).tracking(type.tracking).lineSpacing(lineSpacing)
    }
}

extension View {
    func veraFont(_ type: VeraType) -> some View { modifier(VeraFont(type: type)) }
}

/** Vera's name as it's written everywhere: ivory, with the amber full stop */
struct Wordmark: View {
    var size: CGFloat = 30
    var body: some View {
        HStack(spacing: 0) {
            Text(verbatim: "Vera").foregroundStyle(Dx.ivory)
            Text(verbatim: ".").foregroundStyle(Dx.amber)
        }
        .font(.custom(VeraType.screen.name, fixedSize: size))
        .tracking(size * -0.03)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Vera")
    }
}
