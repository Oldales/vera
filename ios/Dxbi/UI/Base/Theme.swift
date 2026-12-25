import Observation
import SwiftUI
import UIKit

// Vera's tokens (DESIGN.md sections 3, 5 and 7), under the names Android uses (VeraUi.kt, VeraTokens). Screens take their
// colours, sizes and times from here: vera/test/platform/ios-base.test.mjs checks the colours, text styles and times.

extension Color {
    init(hex: UInt32, alpha: Double = 1) {
        self.init(.sRGB, red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255, opacity: alpha)
    }
}

/** "#rrggbb", as the plugin writes a colour */
func veraHex(_ text: String?) -> UInt32? {
    guard let text, text.hasPrefix("#"), text.count == 7 else { return nil }
    return UInt32(text.dropFirst(), radix: 16)
}

/** Vera: the viewer's accent colour (their own, or Settings'), from the plugin's phone.viewers */
@Observable final class VeraAccent {
    static let shared = VeraAccent()
    /** Cinema Amber until the page has said */
    private(set) var rgb: UInt32 = 0xE5A93C
    var colour: Color { Color(hex: rgb) }

    func set(_ hex: String?) {
        guard let next = veraHex(hex), next != rgb else { return }
        rgb = next
    }
}

enum Dx {
    // Ground and surfaces
    static let ground = Color(hex: 0x09090B)
    static let surface = Color(hex: 0x121215)
    static let raised = Color(hex: 0x1B1B20)
    static let placeholder = Color(hex: 0x16161B)
    static let hairline = Color.white.opacity(0.08)
    static let border = Color.white.opacity(0.14)
    static let borderStrong = Color.white.opacity(0.24)
    static let fill = Color.white.opacity(0.08)
    static let fillStrong = Color.white.opacity(0.20)

    // Words
    /** Primary buttons, what's chosen, the wordmark. An action is this, never the accent */
    static let ivory = Color(hex: 0xF4F1EA)
    /** On ivory */
    static let ink = Color(hex: 0x09090B)
    static let text = Color(hex: 0xF4F4F6)
    static let secondary = Color(hex: 0xC8C8D0)
    static let muted = Color(hex: 0x9E9EA9)
    /** The dimmest words may be */
    static let quiet = Color(hex: 0x858592)

    // Colour
    /** Watch progress and what's live: the viewer's own colour, Cinema Amber without one */
    static var accent: Color { VeraAccent.shared.colour }
    /** Words on the accent */
    static var onAccent: Color { ink(on: VeraAccent.shared.rgb) }
    static let amber = Color(hex: 0xE5A93C)
    static let ok = Color(hex: 0x34D374)
    static let warn = Color(hex: 0xE5A93C)
    static let danger = Color(hex: 0xF05252)
    static let imdb = Color(hex: 0xF5C518)

    static func ink(on rgb: UInt32) -> Color { inkIsBlack(on: rgb) ? .black : .white }

    /** Black or white, whichever reads better on [rgb]: at least 4.58:1 on any colour (AccentThemeSpec.lean) */
    static func inkIsBlack(on rgb: UInt32) -> Bool {
        func linear(_ v: UInt32) -> Double {
            let c = Double(v & 0xFF) / 255
            return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
        }
        let light = 0.2126 * linear(rgb >> 16) + 0.7152 * linear(rgb >> 8) + 0.0722 * linear(rgb)
        return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05)
    }
}

enum VeraSpace {
    static let hair: CGFloat = 2
    static let xs: CGFloat = 4
    static let sm: CGFloat = 8
    static let md: CGFloat = 12
    static let lg: CGFloat = 16
    static let xl: CGFloat = 20
    static let xxl: CGFloat = 24
    static let section: CGFloat = 28
    static let xxxl: CGFloat = 32
    /** The screen's side margins, and a sheet's */
    static let gutter: CGFloat = 20
    static let posterGap: CGFloat = 8
    static let gridRowGap: CGFloat = 16
    static let billboardGap: CGFloat = 16
    static let rowBottom: CGFloat = 28
}

enum VeraRadius {
    static let micro: CGFloat = 4
    static let small: CGFloat = 6
    /** A poster in a row */
    static let poster: CGFloat = 8
    /** A poster in a grid, and wide cards */
    static let grid: CGFloat = 10
    static let control: CGFloat = 10
    static let sheet: CGFloat = 16
    static let hero: CGFloat = 18
}

enum VeraSize {
    /** The smallest thing to tap */
    static let touch: CGFloat = 44
    static let button: CGFloat = 48
    static let chip: CGFloat = 36
    static let icon: CGFloat = 20
    static let progress: CGFloat = 3
    /** The navigation bar's, with its buttons at the top of it (iOS 26 leaves room under them) */
    static let bar: CGFloat = { if #available(iOS 26.0, *) { return 54 } else { return 44 } }()

    /** Posters side by side on a screen [width] wide, as on Android */
    static func columns(_ width: CGFloat) -> Int {
        width <= 600 ? 3 : width <= 900 ? 5 : width <= 1200 ? 6 : 7
    }

    /** A poster's width in a row on a screen [width] wide: as many as in a grid, or a little smaller on a narrow phone */
    static func poster(_ width: CGFloat) -> CGFloat {
        let n = CGFloat(columns(width))
        return max((width - VeraSpace.gutter * 2 - VeraSpace.posterGap * (n - 1)) / n, 100).rounded(.down)
    }
}

/** How long things take, in seconds, and how they move. No bounce */
enum VeraMotion {
    static let press = 0.1
    static let calm = 0.12
    static let reveal = 0.12
    static let exit = 0.15
    static let ui = 0.2
    static let move = 0.32
    static let slow = 0.48

    /** Something arriving */
    static func out(_ seconds: Double) -> Animation { .timingCurve(0.16, 1, 0.3, 1, duration: seconds) }
    /** Something changing where it is */
    static func standard(_ seconds: Double) -> Animation { .timingCurve(0.2, 0, 0, 1, duration: seconds) }
    /** Something leaving */
    static func accelerate(_ seconds: Double) -> Animation { .timingCurve(0.3, 0, 0.8, 0.15, duration: seconds) }
    /** [animation], or with Reduce Motion on only a short fade (what moves is the caller's to leave out) */
    static func calm(_ reduceMotion: Bool, _ animation: Animation) -> Animation { reduceMotion ? .linear(duration: calm) : animation }
}

/** A buzz answers a finger, never something Vera does by itself */
@MainActor
enum VeraHaptics {
    /** A chip, a tick, a button */
    static func tick() { UISelectionFeedbackGenerator().selectionChanged() }
    /** Something held (Apple's own hold menus do this themselves) */
    static func hold() { UIImpactFeedbackGenerator(style: .medium).impactOccurred() }
    /** Done, with Undo on screen */
    static func confirm() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
}

/** What only UIKit can colour: the bars' titles and the segmented pickers. Once, before the first screen */
@MainActor
enum VeraAppearance {
    static func apply() {
        let ivory = UIColor(Dx.ivory)
        let bar = UINavigationBar.appearance()
        bar.titleTextAttributes = [.font: VeraType.card.uiFont(17), .foregroundColor: ivory]
        bar.largeTitleTextAttributes = [.font: VeraType.screen.uiFont(30), .foregroundColor: ivory]

        let segments = UISegmentedControl.appearance()
        segments.selectedSegmentTintColor = ivory
        segments.setTitleTextAttributes([.font: VeraType.label.uiFont(), .foregroundColor: UIColor(Dx.secondary)], for: .normal)
        segments.setTitleTextAttributes([.font: VeraType.label.uiFont(), .foregroundColor: UIColor(Dx.ink)], for: .selected)

        // (iOS 26 draws its own glass)
        if #unavailable(iOS 26.0) {
            let tabs = UITabBarAppearance()
            tabs.configureWithDefaultBackground()
            tabs.backgroundColor = UIColor(Color(hex: 0x121216, alpha: 0.86))
            tabs.shadowColor = UIColor(Dx.hairline)
            UITabBar.appearance().standardAppearance = tabs
            UITabBar.appearance().scrollEdgeAppearance = tabs
        }
    }
}

extension View {
    /** The screen's ground, edge to edge */
    func screenBackground() -> some View { background(Dx.ground.ignoresSafeArea()) }
}
