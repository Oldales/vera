import CoreGraphics
import SwiftUI

/** Category slots for Customise Lumi, matching `LumiSlot` in `VeraLumiCustomizerSheet.kt`. */
enum LumiCustomiseSlot: String, CaseIterable, Identifiable, Sendable {
    case body, size, headwear, sides, eyewear, star, eyes, smile

    var id: String { rawValue }

    var label: String {
        switch self {
        case .body: "Body"
        case .size: "Size"
        case .headwear: "Headwear"
        case .sides: "Ears & wings"
        case .eyewear: "Eyewear"
        case .star: "Star"
        case .eyes: "Eyes"
        case .smile: "Smile"
        }
    }

    var sampleWidth: CGFloat {
        switch self {
        case .size: 56
        case .headwear, .sides: 94
        default: 64
        }
    }

    struct Sample: Identifiable, Equatable, Sendable {
        let id: String
        let label: String
        let appearance: LumiAppearance
    }

    /** Cropped static preview options for this slot; the stage above always shows the full look. */
    func samples(for look: LumiAppearance) -> [Sample] {
        let bare = LumiAppearance(bodyId: look.bodyId, flameId: look.flameId, sizeId: look.sizeId)
        switch self {
        case .body:
            return LumiCatalog.bodies.map {
                var a = bare; a.bodyId = $0.id; return Sample(id: $0.id, label: $0.label, appearance: a)
            }
        case .size:
            return LumiBodySize.allCases.map {
                var a = bare; a.sizeId = $0.id; return Sample(id: $0.id, label: $0.label, appearance: a)
            }
        case .star:
            return LumiCatalog.flames.map {
                var a = bare; a.flameId = $0.id; return Sample(id: $0.id, label: $0.label, appearance: a)
            }
        case .eyes:
            return LumiCatalog.eyes.map {
                var a = bare; a.eyeId = $0.id; return Sample(id: $0.id, label: $0.label, appearance: a)
            }
        case .smile:
            return LumiCatalog.smiles.map {
                var a = bare; a.smileId = $0.id; return Sample(id: $0.id, label: $0.label, appearance: a)
            }
        case .headwear:
            return LumiCatalog.accessories.map {
                var a = bare; a.accessoryId = $0.id; return Sample(id: $0.id, label: $0.label, appearance: a)
            }
        case .sides:
            return LumiCatalog.ears.map {
                var a = bare; a.earsId = $0.id; return Sample(id: $0.id, label: $0.label, appearance: a)
            }
        case .eyewear:
            return LumiCatalog.eyewear.map {
                var a = bare; a.eyewearId = $0.id; return Sample(id: $0.id, label: $0.label, appearance: a)
            }
        }
    }

    func apply(_ sample: LumiAppearance, to look: LumiAppearance) -> LumiAppearance {
        var copy = look
        switch self {
        case .body: copy.bodyId = sample.bodyId; return copy
        case .size: copy.sizeId = sample.sizeId; return copy
        case .star: copy.flameId = sample.flameId; return copy
        case .eyes: copy.eyeId = sample.eyeId; return copy
        case .smile: copy.smileId = sample.smileId; return copy
        case .headwear: return look.withHeadwear(sample.accessoryId)
        case .sides: return look.withEars(sample.earsId)
        case .eyewear: copy.eyewearId = sample.eyewearId; return copy
        }
    }

    /** Name of the currently worn piece that picking `sample` would replace due to wardrobe conflict, or `nil`. */
    func replacedPiece(applying sample: LumiAppearance, to look: LumiAppearance) -> String? {
        let choice = apply(sample, to: look)
        if self == .headwear && choice.earsId != look.earsId {
            return LumiCatalog.earsOf(look.earsId).label
        }
        if self == .sides && choice.accessoryId != look.accessoryId {
            return look.accessory.label
        }
        return nil
    }
}

/**
 * Interactive Projection Darkroom customiser for Lumi (Settings -> Look & sound -> Customise Lumi).
 * Mirrors `LumiCustomizerSheet` in `VeraLumiCustomizerSheet.kt`.
 */
struct CustomiseLumiView: View {
    @State private var lookStore = VeraLumiLook.shared
    @State private var activeTab: LumiCustomiseSlot = .body

    var body: some View {
        CustomiseLumiContent(
            appearance: lookStore.appearance,
            startScreenStyle: lookStore.startScreenStyle,
            activeTab: $activeTab,
            onAppearanceChange: { lookStore.appearance = $0 },
            onUseFlare: { lookStore.startScreenStyle = "lumi_flare" }
        )
        .navigationTitle("Customise Lumi")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if !lookStore.appearance.isDefault {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Reset") {
                        VeraHaptics.tick()
                        lookStore.appearance = .default
                    }
                    .foregroundStyle(Dx.ivory)
                }
            }
        }
    }
}

/** Self-contained body shared by `CustomiseLumiView` and unit-test visual verification sheets. */
struct CustomiseLumiContent: View {
    var appearance: LumiAppearance
    var startScreenStyle: String
    @Binding var activeTab: LumiCustomiseSlot
    var stillOverride: Bool? = nil
    var coversScreen: Bool = true
    var scrollable: Bool = true
    var onAppearanceChange: (LumiAppearance) -> Void
    var onUseFlare: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var previewPhysics: LumiStagePhysics
    @State private var boundPreviewStyle: String

    init(
        appearance: LumiAppearance,
        startScreenStyle: String,
        activeTab: Binding<LumiCustomiseSlot>,
        stillOverride: Bool? = nil,
        coversScreen: Bool = true,
        scrollable: Bool = true,
        onAppearanceChange: @escaping (LumiAppearance) -> Void,
        onUseFlare: @escaping () -> Void
    ) {
        self.appearance = appearance
        self.startScreenStyle = startScreenStyle
        self._activeTab = activeTab
        self.stillOverride = stillOverride
        self.coversScreen = coversScreen
        self.scrollable = scrollable
        self.onAppearanceChange = onAppearanceChange
        self.onUseFlare = onUseFlare
        let initialStyle = Self.resolvedPreviewStyle(for: startScreenStyle)
        self._previewPhysics = State(initialValue: Self.makePreviewPhysics(style: initialStyle))
        self._boundPreviewStyle = State(initialValue: initialStyle)
    }

    static func resolvedPreviewStyle(for startScreenStyle: String) -> String {
        switch startScreenStyle {
        case "lumi": "lumi"
        case "lumi_spiral": "lumi_spiral"
        default: "lumi_flare"
        }
    }

    static func makePreviewPhysics(style: String) -> LumiStagePhysics {
        let p = LumiStagePhysics.forStyle(style)
        p.setPreviewState(.awe)
        p.naps = false
        return p
    }

    private var calm: Bool { stillOverride ?? reduceMotion }
    private var previewStyle: String { Self.resolvedPreviewStyle(for: startScreenStyle) }

    var body: some View {
        Group {
            if scrollable {
                ScrollView { contentStack }
            } else {
                contentStack
            }
        }
        .screenBackground()
        .background { if coversScreen { LumiCoversScreen() } }
        .onChange(of: previewStyle) { _, next in syncPhysics(for: next) }
        .onChange(of: appearance.flameId) { _, _ in
            if !calm && activeTab == .star {
                previewPhysics.replayIntro()
            }
        }
    }

    private var contentStack: some View {
        VStack(alignment: .leading, spacing: VeraSpace.md) {
            stagePreview
                .padding(.horizontal, VeraSpace.gutter)

            if startScreenStyle == "cinema" {
                cinemaBanner
                    .padding(.horizontal, VeraSpace.gutter)
            }

            if scrollable {
                ChipRow { categoryChips }
            } else {
                HStack(spacing: VeraSpace.sm) { categoryChips }
                    .padding(.horizontal, VeraSpace.gutter)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .clipped()
            }

            optionRow
        }
        .padding(.vertical, VeraSpace.md)
    }

    private var categoryChips: some View {
        ForEach(LumiCustomiseSlot.allCases) { slot in
            Chip(text: slot.label, on: activeTab == slot) {
                activeTab = slot
            }
        }
    }

    private func syncPhysics(for style: String) {
        if boundPreviewStyle == style && previewPhysics.matchesStyle(style) { return }
        boundPreviewStyle = style
        previewPhysics = Self.makePreviewPhysics(style: style)
    }

    private var stagePreview: some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.hero, style: .continuous)
        return ZStack {
            LumiLoadingStage(
                style: previewStyle,
                physics: previewPhysics,
                apertureIntensity: 1,
                appearance: appearance,
                consumeDrag: true,
                coversScreen: false,
                stillOverride: scrollable ? stillOverride : true
            )
            .id(ObjectIdentifier(previewPhysics))
        }
        .modifier(LumiPreviewAccessibility(calm: calm) {
            VeraHaptics.tick()
            previewPhysics.pressBody(0)
            previewPhysics.releaseBody(lifted: true, heldMs: 40)
        })
        .frame(maxWidth: .infinity)
        .frame(height: 256)
        .background(Dx.ground)
        .clipShape(shape)
        .overlay(shape.strokeBorder(Dx.hairline))
        .overlay(alignment: .top) {
            if !calm {
                HStack(alignment: .top, spacing: VeraSpace.sm) {
                    Text("Tap Lumi to react")
                        .veraFont(.micro)
                        .foregroundStyle(Dx.quiet)
                        .lineLimit(1)
                        .padding(.leading, VeraSpace.lg)
                        .padding(.top, VeraSpace.md)
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)

                    Spacer(minLength: VeraSpace.xs)

                    Button {
                        VeraHaptics.tick()
                        previewPhysics.replayIntro()
                    } label: {
                        Text("Replay")
                            .veraFont(.micro)
                            .foregroundStyle(Dx.ivory)
                            .lineLimit(1)
                            .padding(.horizontal, VeraSpace.md)
                            .padding(.vertical, VeraSpace.sm)
                            .background(Dx.raised, in: .capsule)
                            .overlay(Capsule().strokeBorder(Dx.border))
                            .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch)
                            .contentShape(.rect)
                    }
                    .buttonStyle(VeraPressStyle())
                    .padding(.trailing, VeraSpace.xs)
                    .padding(.top, VeraSpace.xs)
                }
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
            }
        }
    }

    private var cinemaBanner: some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.control, style: .continuous)
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: VeraSpace.sm) {
                cinemaLabel
                Spacer(minLength: 0)
                useFlareButton
            }
            VStack(alignment: .leading, spacing: VeraSpace.sm) {
                cinemaLabel
                useFlareButton
            }
        }
        .padding(.horizontal, VeraSpace.md)
        .padding(.vertical, VeraSpace.xs)
        .background(Dx.fill, in: shape)
        .overlay(shape.strokeBorder(Dx.hairline))
    }

    private var cinemaLabel: some View {
        Text("Loading screen is Cinema backdrop")
            .veraFont(.meta)
            .foregroundStyle(Dx.muted)
    }

    private var useFlareButton: some View {
        Button {
            VeraHaptics.tick()
            onUseFlare()
        } label: {
            Text("Use Lumi flare")
                .veraFont(.micro)
                .foregroundStyle(Dx.ink)
                .padding(.horizontal, VeraSpace.md)
                .padding(.vertical, VeraSpace.sm)
                .background(Dx.ivory, in: .capsule)
                .frame(minHeight: VeraSize.touch)
                .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle())
    }

    private var optionRow: some View {
        let options = activeTab.samples(for: appearance)
        let sampleW = activeTab.sampleWidth
        return Group {
            if scrollable {
                ScrollView(.horizontal) {
                    LazyHStack(spacing: VeraSpace.xs + VeraSpace.hair) {
                        optionCards(options: options, sampleW: sampleW)
                    }
                    .padding(.horizontal, VeraSpace.gutter)
                }
                .scrollIndicators(.hidden)
                .id(activeTab)
            } else {
                HStack(spacing: VeraSpace.xs + VeraSpace.hair) {
                    optionCards(options: options, sampleW: sampleW)
                }
                .padding(.horizontal, VeraSpace.gutter)
                .frame(maxWidth: .infinity, alignment: .leading)
                .clipped()
            }
        }
    }

    @ViewBuilder
    private func optionCards(options: [LumiCustomiseSlot.Sample], sampleW: CGFloat) -> some View {
        ForEach(options) { item in
            let choice = activeTab.apply(item.appearance, to: appearance)
            let replaced = activeTab.replacedPiece(applying: item.appearance, to: appearance)
            let picked = choice == appearance
            let cardShape = RoundedRectangle(cornerRadius: VeraRadius.control, style: .continuous)
            Button {
                VeraHaptics.tick()
                onAppearanceChange(choice)
            } label: {
                VStack(spacing: VeraSpace.xs) {
                    LumiSampleCanvas(sample: item.appearance, slot: activeTab)
                        .frame(width: sampleW, height: 46)
                        .clipShape(.rect(cornerRadius: VeraRadius.poster))
                    Text(item.label)
                        .veraFont(.micro)
                        .foregroundStyle(picked ? Dx.text : Dx.muted)
                        .lineLimit(1)
                    // Reserve one caption line so the strip stays still across tabs and choices.
                    Text(replaced.map { "Replaces \($0)" } ?? " ")
                        .veraFont(.micro)
                        .foregroundStyle(Dx.secondary)
                        .lineLimit(1)
                        .opacity(replaced == nil ? 0 : 1)
                        .accessibilityHidden(replaced == nil)
                }
                .padding(.horizontal, VeraSpace.xs + VeraSpace.hair)
                .padding(.vertical, VeraSpace.sm - 1)
                .frame(minHeight: VeraSize.touch)
                .background(picked ? Dx.fill : Dx.ground, in: cardShape)
                .overlay(cardShape.strokeBorder(picked ? Dx.ivory : Dx.hairline))
                .contentShape(cardShape)
            }
            .buttonStyle(VeraPressStyle())
            .accessibilityAddTraits(picked ? .isSelected : [])
        }
    }
}

private struct LumiPreviewAccessibility: ViewModifier {
    var calm: Bool
    var onReact: () -> Void

    func body(content: Content) -> some View {
        if calm {
            content
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Lumi preview")
                .accessibilityAddTraits(.isImage)
        } else {
            content
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Lumi preview")
                .accessibilityHint("Make Lumi react")
                .accessibilityAddTraits(.isButton)
                .accessibilityAction(.default, onReact)
        }
    }
}

/** Static crop of the stage artwork matching `Modifier.lumiSample` in `VeraLumiCustomizerSheet.kt`. */
private struct LumiSampleCanvas: View {
    var sample: LumiAppearance
    var slot: LumiCustomiseSlot

    var body: some View {
        Canvas(opaque: false, rendersAsynchronously: false) { context, size in
            let w = Float(size.width)
            let h = Float(size.height)
            guard w > 1, h > 1 else { return }
            let cx = w * 0.5
            let artWidth: Float = switch slot {
            case .eyes: w * 1.34
            case .smile: w * 2.6
            case .headwear, .sides: min(w * 0.63, h * 0.86)
            case .body: w * 0.80
            case .size: w * 0.84
            default: w * 0.94
            }
            let baseline: Float = switch slot {
            case .eyes: h * 0.5 + 33 * artWidth / 136
            case .smile: h * 0.5 + 24 * artWidth / 136
            default: h - 2
            }
            let art = LumiStageArt(appearance: sample, width: artWidth, cx: cx, height: h, baseLine: baseline)
            context.withCGContext { cg in
                if slot == .star {
                    cg.saveGState()
                    cg.translateBy(x: CGFloat(cx), y: CGFloat(h * 0.5))
                    let sc = CGFloat(h / 86)
                    cg.scaleBy(x: sc, y: sc)
                    cg.rotate(by: -6 * .pi / 180)
                    art.drawStarShape(cg)
                    cg.restoreGState()
                } else {
                    art.drawBody(cg, starPop: 0, calm: true)
                    art.drawFace(cg, showEyes: slot != .smile)
                    if sample.hasGlasses { art.drawGlasses(cg) }
                }
            }
        }
        .accessibilityHidden(true)
    }
}
