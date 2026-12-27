import SwiftUI

// Buttons, chips, badges and the other small parts (DESIGN.md sections 5 to 7). All of them together: Gallery.swift.

/** What a finger does to a card or a button: it gives a little, and nothing dims (still under Reduce Motion) */
struct VeraPressStyle: ButtonStyle {
    var scale: CGFloat = 0.96
    func makeBody(configuration: Configuration) -> some View {
        Face(configuration: configuration, scale: scale)
    }

    private struct Face: View {
        @Environment(\.accessibilityReduceMotion) private var reduceMotion
        var configuration: ButtonStyleConfiguration
        var scale: CGFloat
        var body: some View {
            configuration.label
                .scaleEffect(!reduceMotion && configuration.isPressed ? scale : 1)
                .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.press)), value: configuration.isPressed)
        }
    }
}

/** A 48 pt button's look, for anything that is one (a Button, a NavigationLink, a ShareLink) */
struct VeraButtonStyle: ButtonStyle {
    enum Kind { case primary, secondary, destructive }
    var kind = Kind.secondary
    /** As wide as it may be, rather than as its words */
    var wide = false

    func makeBody(configuration: Configuration) -> some View { Face(configuration: configuration, kind: kind, wide: wide) }

    private struct Face: View {
        @Environment(\.isEnabled) private var enabled
        @Environment(\.dynamicTypeSize) private var textSize
        @Environment(\.accessibilityReduceMotion) private var reduceMotion
        var configuration: ButtonStyleConfiguration
        var kind: Kind
        var wide: Bool

        private var words: Color {
            switch kind {
            case .primary: Dx.ink
            case .secondary: Dx.text
            case .destructive: Dx.danger
            }
        }

        var body: some View {
            let shape = RoundedRectangle(cornerRadius: VeraRadius.control)
            configuration.label
                .labelStyle(VeraLabelStyle())
                .veraFont(.control)
                .multilineTextAlignment(.center)
                // (at the largest text sizes a word wider than the button would break in the middle: the words stop growing
                // at the second of them, and shrink to fit)
                .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                .lineLimit(textSize.isAccessibilitySize ? 1 : nil)
                .minimumScaleFactor(textSize.isAccessibilitySize ? 0.5 : 1)
                .foregroundStyle(words)
                .padding(.horizontal, VeraSpace.xl)
                .padding(.vertical, VeraSpace.sm)
                .frame(maxWidth: wide ? .infinity : nil, minHeight: VeraSize.button)
                .background(kind == .primary ? Dx.ivory : Dx.raised, in: shape)
                .overlay { if kind != .primary { shape.strokeBorder(Dx.border) } }
                .contentShape(shape)
                .opacity(enabled ? 1 : 0.45)
                .scaleEffect(!reduceMotion && configuration.isPressed ? 0.96 : 1)
                .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.press)), value: configuration.isPressed)
        }
    }
}

/** An icon and its words, 10 pt apart */
private struct VeraLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: VeraSpace.sm + VeraSpace.hair) {
            configuration.icon
            configuration.title
        }
    }
}

struct VeraButton: View {
    var label: String
    var icon: String?
    var kind = VeraButtonStyle.Kind.secondary
    var wide = false
    var action: () -> Void

    var body: some View {
        Button {
            VeraHaptics.tick()
            action()
        } label: {
            if let icon { Label(label, systemImage: icon) } else { Text(label) }
        }
        .buttonStyle(VeraButtonStyle(kind: kind, wide: wide))
    }
}

/** The face of a round button (+, ⋯): also what a Menu shows */
struct CircleFace: View {
    var icon: String
    var size: CGFloat = VeraSize.button
    var body: some View {
        Image(systemName: icon)
            .font(.system(size: size * 0.38, weight: .semibold))
            .foregroundStyle(Dx.text)
            .contentTransition(.symbolEffect(.replace))
            .frame(width: size, height: size)
            .background(Dx.raised, in: .circle)
            .overlay(Circle().strokeBorder(Dx.border))
            .contentShape(.circle)
    }
}

struct CircleButton: View {
    var icon: String
    /** What it does, for VoiceOver */
    var label: String
    var action: () -> Void
    var body: some View {
        Button {
            VeraHaptics.tick()
            action()
        } label: {
            CircleFace(icon: icon)
        }
        .buttonStyle(VeraPressStyle())
        .accessibilityLabel(label)
    }
}

/** A round glass button. Glass is for what floats over a picture: the player's controls */
struct GlassCircle: View {
    var icon: String
    var label: String
    var size: CGFloat = 50
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: size * 0.4, weight: .semibold))
                .frame(width: size - 14, height: size - 14)
                .contentTransition(.symbolEffect(.replace))
        }
        .dxGlassButton()
        .buttonBorderShape(.circle)
        .accessibilityLabel(label)
    }
}

/** A chip's face: ivory when it's on. 36 pt to see, 44 to tap */
struct ChipFace: View {
    enum Tail { case none, menu, clear }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var text: String
    var on = false
    var tail = Tail.none

    var body: some View {
        HStack(spacing: VeraSpace.xs + VeraSpace.hair) {
            Text(text).lineLimit(1)
            if tail != .none {
                Image(systemName: tail == .menu ? "chevron.down" : "xmark").imageScale(.small).accessibilityHidden(true)
            }
        }
        .veraFont(.label)
        .foregroundStyle(on ? Dx.ink : Dx.text)
        .padding(.horizontal, VeraSpace.md + VeraSpace.hair)
        .frame(minHeight: VeraSize.chip)
        .background(on ? Dx.ivory : Dx.fill, in: .capsule)
        .frame(minHeight: VeraSize.touch)
        .contentShape(.rect)
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui)), value: on)
    }
}

struct Chip: View {
    var text: String
    var on = false
    var tail = ChipFace.Tail.none
    var action: () -> Void
    var body: some View {
        Button {
            VeraHaptics.tick()
            action()
        } label: {
            ChipFace(text: text, on: on, tail: tail)
        }
        .buttonStyle(VeraPressStyle())
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/** Chips in a line that scrolls sideways */
struct ChipRow<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: VeraSpace.sm) { content }.padding(.horizontal, VeraSpace.gutter)
        }
        .scrollIndicators(.hidden)
    }
}

/** A technical fact about a stream or a title: 4K, HDR, INSTANT */
struct Badge: View {
    enum Tone { case filled, plain, quiet, ok, warn, danger }
    var text: String
    var tone = Tone.plain

    private var words: Color {
        switch tone {
        case .filled: Dx.ink
        case .plain: Dx.text
        case .quiet: Dx.muted
        case .ok: Dx.ok
        case .warn: Dx.warn
        case .danger: Dx.danger
        }
    }

    private var back: Color {
        switch tone {
        case .filled: Dx.ivory
        case .plain, .quiet: .clear
        case .ok, .warn, .danger: words.opacity(0.14)
        }
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.micro)
        Text(text)
            .veraFont(.micro)
            // (a row of them has no room for the largest text sizes: each would be three dots)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            .lineLimit(1)
            .foregroundStyle(words)
            .padding(.horizontal, VeraSpace.xs + VeraSpace.hair)
            .padding(.vertical, VeraSpace.hair)
            .background(back, in: shape)
            .overlay { if tone == .plain || tone == .quiet { shape.strokeBorder(Dx.borderStrong) } }
    }
}

/** How far into something they are. Nothing begun draws nothing */
struct ProgressLine: View {
    var value: Double
    var body: some View {
        GeometryReader { g in
            Rectangle().fill(Dx.fillStrong)
                .overlay(alignment: .leading) {
                    if value > 0 { Rectangle().fill(Dx.accent).frame(width: g.size.width * min(max(value, 0.02), 1)) }
                }
        }
        .frame(height: VeraSize.progress)
        .accessibilityHidden(true)
    }
}

/** Something is on its way */
struct Loading: View {
    var text: String?
    var body: some View {
        HStack(spacing: VeraSpace.sm + VeraSpace.hair) {
            ProgressView().tint(Dx.muted)
            if let text { Text(text).foregroundStyle(Dx.muted) }
        }
        .frame(maxWidth: .infinity)
        .padding(VeraSpace.xxxl)
    }
}

extension View {
    /** A text field's box, for one that isn't in a VeraList */
    func veraField(vertical: CGFloat = VeraSpace.sm) -> some View {
        padding(.horizontal, VeraSpace.lg)
            .padding(.vertical, vertical)
            .frame(minHeight: VeraSize.button)
            .foregroundStyle(Dx.text)
            .background(Dx.raised, in: .rect(cornerRadius: VeraRadius.control))
            .overlay(RoundedRectangle(cornerRadius: VeraRadius.control).strokeBorder(Dx.border))
    }
}

extension Text {
    /** A text field's placeholder, bright enough to read on Dx.raised */
    static func veraPrompt(_ text: String) -> Text { Text(text).foregroundStyle(Dx.quiet) }
}
