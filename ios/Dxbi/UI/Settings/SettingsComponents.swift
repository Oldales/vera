import SwiftUI

// Shared Settings pieces: flat rows on Dx.ground matching Android's VeraSettingsComponents.kt.

/** Search box at the top of Settings (matches Android's SettingsSearch without colliding with iOS 26's inline nav bar) */
struct SettingsSearchBar: View {
    @Binding var query: String

    var body: some View {
        HStack(spacing: VeraSpace.sm) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 16, weight: .medium))
                .foregroundStyle(Dx.muted)
                .accessibilityHidden(true)
            TextField("Search settings", text: $query)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .accessibilityLabel("Search settings")
            if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 16))
                        .foregroundStyle(Dx.muted)
                        .frame(width: VeraSize.touch, height: VeraSize.touch)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
            }
        }
        .veraField()
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.xs)
        .padding(.bottom, VeraSpace.sm)
    }
}

struct SettingsGroupHeading: View {
    var title: String
    var first = false

    var body: some View {
        Text(title)
            .veraFont(.label)
            .foregroundStyle(Dx.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.top, first ? VeraSpace.md : VeraSpace.xxl)
            .padding(.bottom, VeraSpace.sm)
            .accessibilityAddTraits(.isHeader)
    }
}

struct SettingsHairline: View {
    var leading: CGFloat = VeraSpace.gutter

    var body: some View {
        Rectangle()
            .fill(Dx.hairline)
            .frame(height: 1)
            .padding(.leading, leading)
            .padding(.trailing, VeraSpace.gutter)
            .accessibilityHidden(true)
    }
}

struct SettingsStatusChip: View {
    var label: String
    var ok: Bool

    var body: some View {
        HStack(spacing: VeraSpace.xs) {
            Circle()
                .fill(ok ? Dx.ok : Dx.quiet)
                .frame(width: 6, height: 6)
            Text(label)
                .veraFont(.meta)
                .foregroundStyle(ok ? Dx.ok : Dx.muted)
                .lineLimit(1)
        }
        .padding(.horizontal, VeraSpace.sm)
        .padding(.vertical, VeraSpace.xs)
        .background((ok ? Dx.ok.opacity(0.14) : Dx.fill), in: .capsule)
        .overlay(Capsule().strokeBorder(ok ? Dx.ok.opacity(0.35) : Dx.border))
        .fixedSize()
    }
}

/** Circular accent swatch using Base's ViewerFace so screens keep no hex literals of their own */
struct AccentSwatchDot: View {
    var key: String?
    var size: CGFloat = 14

    var body: some View {
        ViewerFace(viewer: Viewer(id: "", name: "", rgb: SettingsCatalog.accentPreviewRgb(key)), size: size)
            .overlay(Circle().strokeBorder(Dx.border))
    }
}

/** One section on the Settings index */
struct SettingsSectionRow: View {
    var section: SettingsSectionSpec
    var isFirst: Bool
    var chips: [String] = []

    var body: some View {
        VStack(spacing: 0) {
            if !isFirst { SettingsHairline(leading: 58) }
            HStack(spacing: VeraSpace.lg) {
                Image(systemName: section.symbol)
                    .font(.system(size: 20, weight: .regular))
                    .foregroundStyle(Dx.muted)
                    .frame(width: 24, height: 24)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                    Text(section.name)
                        .veraFont(.control)
                        .foregroundStyle(Dx.text)
                    Text(section.summary)
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                    if !chips.isEmpty {
                        Text(chips.joined(separator: " · "))
                            .veraFont(.small)
                            .foregroundStyle(Dx.muted)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Dx.quiet)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.md + VeraSpace.xs)
            .frame(minHeight: 60)
            .contentShape(.rect)
        }
        .accessibilityElement(children: .combine)
    }
}

/** One setting row: toggle (with optional info button), choice, typed input, or navigation link */
struct SettingRowView: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var setting: Setting
    var isFirst: Bool
    var blocked: String?
    var status: (label: String, ok: Bool)?
    var note: String?
    var onToggle: (Bool) -> Void
    var onOpen: () -> Void
    var onInfo: () -> Void

    private var enabled: Bool { blocked == nil }
    private var line: String { blocked ?? SettingsCatalog.summary(of: setting) }

    var body: some View {
        VStack(spacing: 0) {
            if !isFirst { SettingsHairline() }
            if setting.type == "toggle" {
                toggleRow
            } else if let route = SettingsCatalog.route(for: setting.key), enabled {
                NavigationLink(value: route) {
                    tappableRowContent
                }
                .buttonStyle(VeraPressStyle(scale: 0.982))
            } else {
                Button {
                    VeraHaptics.tick()
                    onOpen()
                } label: {
                    tappableRowContent
                }
                .buttonStyle(VeraPressStyle(scale: 0.982))
                .disabled(!enabled)
            }
        }
    }

    private var labelColumn: some View {
        let headingRow = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.xs))
            : AnyLayout(HStackLayout(spacing: VeraSpace.sm))
        return VStack(alignment: .leading, spacing: VeraSpace.hair) {
            headingRow {
                Text(SettingsCatalog.name(of: setting))
                    .veraFont(.control)
                    .foregroundStyle(Dx.text)
                    .fixedSize(horizontal: false, vertical: true)
                if let status {
                    SettingsStatusChip(label: status.label, ok: status.ok)
                }
            }
            if !line.isEmpty {
                if setting.key == "look.accent" && enabled {
                    HStack(spacing: VeraSpace.xs + VeraSpace.hair) {
                        AccentSwatchDot(key: setting.textValue, size: 12)
                        Text(line)
                            .veraFont(.small)
                            .foregroundStyle(Dx.muted)
                    }
                } else {
                    Text(line)
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                }
            }
            if enabled, let note, !note.isEmpty {
                Text(note)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.quiet)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .opacity(enabled ? 1 : 0.45)
    }

    private var tappableRowContent: some View {
        HStack(spacing: VeraSpace.md) {
            labelColumn
            Image(systemName: "chevron.right")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Dx.quiet)
                .opacity(enabled ? 1 : 0.45)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.vertical, VeraSpace.md)
        .frame(minHeight: 60)
        .contentShape(.rect)
    }

    private var toggleRow: some View {
        HStack(spacing: VeraSpace.xs) {
            Button {
                VeraHaptics.tick()
                onToggle(!setting.isOn)
            } label: {
                labelColumn
                    .padding(.vertical, VeraSpace.md)
                    .frame(minHeight: 60)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(!enabled)
            .accessibilityLabel(SettingsCatalog.name(of: setting))
            .accessibilityValue(setting.isOn ? "On" : "Off")
            .accessibilityHint(line)

            if SettingsCatalog.hasMoreInfo(setting) {
                Button {
                    VeraHaptics.tick()
                    onInfo()
                } label: {
                    Image(systemName: "info.circle")
                        .font(.system(size: 18, weight: .regular))
                        .foregroundStyle(Dx.quiet)
                        .frame(width: VeraSize.touch, height: VeraSize.touch)
                        .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.92))
                .accessibilityLabel("About \(SettingsCatalog.name(of: setting))")
            }

            Toggle(
                SettingsCatalog.name(of: setting),
                isOn: Binding(get: { setting.isOn }, set: { newVal in
                    VeraHaptics.tick()
                    onToggle(newVal)
                })
            )
            .labelsHidden()
            .tint(Dx.accent)
            .disabled(!enabled)
        }
        .padding(.horizontal, VeraSpace.gutter)
    }
}

/** 16:9 widescreen live subtitle preview matching Android's VeraSubtitlePreview */
struct SubtitlePreviewCard: View {
    var sizePct: Int
    var bold: Bool
    var textHex: String?
    var bgHex: String?
    var outlineHex: String?

    private var textColor: Color {
        Self.resolve(textHex, fallback: Dx.text)
    }

    private var bgColor: Color {
        Self.resolve(bgHex, fallback: .clear)
    }

    private var hasOutline: Bool {
        guard let hex = outlineHex, !hex.isEmpty else { return true }
        return !(hex.count == 9 && hex.hasSuffix("00"))
    }

    private var outlineColor: Color {
        Self.resolve(outlineHex, fallback: Dx.ink)
    }

    private var scaleFactor: CGFloat {
        let clamped = min(max(Double(sizePct), 75), 175)
        return CGFloat(clamped / 100.0)
    }

    private static func resolve(_ hex: String?, fallback: Color) -> Color {
        guard let raw = hex?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased(), !raw.isEmpty else { return fallback }
        if raw.count == 9 && raw.hasSuffix("00") { return .clear }
        let rgb = String(raw.prefix(7))
        switch rgb {
        case "#FFFFFF": return Dx.text
        case "#FFFF00": return Dx.imdb
        case "#000000": return Dx.ink
        case "#808080": return Dx.quiet
        default: return fallback
        }
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.control)
        ZStack {
            LinearGradient(colors: [Dx.surface, Dx.raised, Dx.ground], startPoint: .top, endPoint: .bottom)
            RadialGradient(colors: [Dx.accent.opacity(0.22), .clear], center: UnitPoint(x: 0.28, y: 0.34), startRadius: 8, endRadius: 180)
            RadialGradient(colors: [Dx.secondary.opacity(0.14), .clear], center: UnitPoint(x: 0.78, y: 0.28), startRadius: 8, endRadius: 140)

            VStack {
                HStack {
                    Text("LIVE PREVIEW")
                        .veraFont(.micro)
                        .foregroundStyle(Dx.secondary.opacity(0.78))
                    Spacer()
                    Text(bold ? "\(sizePct)% · Bold" : "\(sizePct)%")
                        .veraFont(.micro)
                        .foregroundStyle(Dx.secondary)
                        .padding(.horizontal, VeraSpace.sm)
                        .padding(.vertical, VeraSpace.hair)
                        .background(Dx.ground.opacity(0.56), in: .capsule)
                }
                .padding(.horizontal, VeraSpace.md)
                .padding(.vertical, VeraSpace.sm)

                Spacer()

                Text("Two lines of dialogue look like\nthis over a movie scene.")
                    .veraFont(.small)
                    .fontWeight(bold ? .bold : .regular)
                    .foregroundStyle(textColor)
                    .multilineTextAlignment(.center)
                    .scaleEffect(scaleFactor)
                    .shadow(color: hasOutline ? outlineColor : .clear, radius: hasOutline ? 1.5 : 0, x: 0, y: 0)
                    .shadow(color: hasOutline ? outlineColor : .clear, radius: hasOutline ? 1.5 : 0, x: 0, y: 1)
                    .padding(.horizontal, bgColor == .clear ? 0 : VeraSpace.sm)
                    .padding(.vertical, bgColor == .clear ? 0 : VeraSpace.xs)
                    .background(bgColor, in: RoundedRectangle(cornerRadius: VeraRadius.micro))
                    .padding(.horizontal, VeraSpace.md)
                    .padding(.bottom, VeraSpace.md)
            }
        }
        .aspectRatio(16 / 9, contentMode: .fit)
        .frame(maxWidth: 460)
        .dynamicTypeSize(...DynamicTypeSize.large)
        .clipShape(shape)
        .overlay(shape.strokeBorder(Dx.border))
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.vertical, VeraSpace.sm)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Subtitle preview, \(sizePct) percent\(bold ? ", bold" : "")")
    }
}

/** Parental PIN gate for Settings and Addons on a kids profile (fails closed when the page doesn't answer) */
struct KidsPinGateView: View {
    @Environment(Stremio.self) private var stremio
    var reason = "Settings and Addons need the parental PIN."
    var onUnlocked: () -> Void
    var onCancel: () -> Void

    private enum StateKind { case checking, unavailable, needPin }

    @State private var state = StateKind.checking
    @State private var pin = ""
    @State private var busy = false
    @State private var problem: String?
    @FocusState private var focused: Bool

    var body: some View {
        ScrollView {
            VStack(spacing: VeraSpace.lg) {
                switch state {
                case .checking:
                    Loading(text: "Checking access…")
                case .unavailable:
                    ReachFailure(
                        title: "Vera isn't ready yet",
                        text: "Try again in a moment."
                    ) {
                        Task { await check() }
                    }
                    VeraButton(label: "Back", wide: true) { onCancel() }
                        .frame(maxWidth: 340)
                        .padding(.horizontal, VeraSpace.gutter)
                case .needPin:
                    VStack(spacing: VeraSpace.md) {
                        Image(systemName: "lock.fill")
                            .font(.system(size: 32, weight: .medium))
                            .foregroundStyle(Dx.muted)
                            .frame(width: 64, height: 64)
                            .background(Dx.surface, in: .circle)
                            .overlay(Circle().strokeBorder(Dx.hairline))
                            .accessibilityHidden(true)
                        Text("Parental PIN")
                            .veraFont(.editorial)
                            .foregroundStyle(Dx.ivory)
                            .accessibilityAddTraits(.isHeader)
                        Text(reason)
                            .veraFont(.small)
                            .foregroundStyle(Dx.secondary)
                            .multilineTextAlignment(.center)
                        SecureField("PIN", text: $pin)
                            .keyboardType(.numberPad)
                            .textContentType(.oneTimeCode)
                            .focused($focused)
                            .veraField()
                            .onSubmit { verify() }
                        if let problem {
                            Text(problem)
                                .veraFont(.small)
                                .foregroundStyle(Dx.danger)
                                .multilineTextAlignment(.center)
                        }
                        VeraButton(label: busy ? "Checking…" : "Unlock", kind: .primary, wide: true) { verify() }
                            .disabled(busy || pin.trimmingCharacters(in: .whitespaces).isEmpty)
                        VeraButton(label: "Cancel", wide: true) { onCancel() }
                            .disabled(busy)
                    }
                    .frame(maxWidth: 380)
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.top, VeraSpace.xxxl)
                }
            }
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .screenBackground()
        .task { await check() }
    }

    private func check() async {
        state = .checking
        problem = nil
        guard let locked = await stremio.veraLocked() else {
            state = .unavailable
            return
        }
        if !locked {
            stremio.profilesLane.kidsUnlocked = true
            onUnlocked()
            return
        }
        let probe = await stremio.veraUnlock(nil)
        if probe?.bool("ok") == true {
            stremio.profilesLane.kidsUnlocked = true
            onUnlocked()
            return
        }
        if probe?.bool("locked") == true {
            problem = PinWait.text(probe?.double("retryAfterMs") ?? 0)
        }
        state = .needPin
        focused = true
    }

    private func verify() {
        let typed = pin.trimmingCharacters(in: .whitespaces)
        guard !typed.isEmpty, !busy else { return }
        pin = ""
        busy = true
        problem = nil
        Task {
            let r = await stremio.veraUnlock(typed)
            busy = false
            if r?.bool("ok") == true {
                stremio.profilesLane.kidsUnlocked = true
                onUnlocked()
            } else if r?.bool("locked") == true {
                problem = PinWait.text(r?.double("retryAfterMs") ?? 0)
            } else {
                problem = "That isn't the parental PIN."
            }
        }
    }
}
