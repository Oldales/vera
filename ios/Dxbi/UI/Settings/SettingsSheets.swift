import SwiftUI

// Sheets opened from a Settings row: choices, searchable languages, toggle info, typed input / secret key, streaming server.

/** Tells the VeraSheet around this ScrollView how tall its content is, so on an iPad the sheet is no taller (VeraList says it itself) */
private struct TellsSheetHeight: ViewModifier {
    @Environment(\.veraSheetMeasure) private var measure

    func body(content: Content) -> some View {
        content.onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { _, height in
            measure?(height)
        }
    }
}

extension View {
    func tellsSheetHeight() -> some View { modifier(TellsSheetHeight()) }
}

struct SettingSheetTarget: Identifiable, Hashable {
    var key: String
    var session: ProfileWriteSession
    var id: Self { self }

    @MainActor
    func isCurrent(in stremio: Stremio) -> Bool {
        stremio.profileWriteSession == session
    }
}

/** Choice picker sheet (Accent colour, Quality, Billboard rotation, Subtitle colour, Play videos in, …) */
struct SettingChoiceSheet: View {
    @Environment(\.dismiss) private var dismiss
    var setting: Setting
    var onPick: (String) -> Void

    var body: some View {
        VeraSheet(title: SettingsCatalog.name(of: setting), detents: [.medium, .large]) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    let about = SettingsCatalog.longText(of: setting)
                    if !about.isEmpty {
                        Text(about)
                            .veraFont(.small)
                            .foregroundStyle(Dx.muted)
                            .padding(.horizontal, VeraSpace.gutter)
                            .padding(.top, VeraSpace.sm)
                            .padding(.bottom, VeraSpace.lg)
                    }
                    ForEach(setting.options, id: \.value) { option in
                        let selected = option.value == setting.value
                        Button {
                            VeraHaptics.tick()
                            onPick(option.value)
                            dismiss()
                        } label: {
                            HStack(spacing: VeraSpace.md) {
                                if setting.key == "look.accent" {
                                    let raw = (Json.decode(option.value) as? String) ?? ""
                                    AccentSwatchDot(key: raw, size: 20)
                                }
                                Text(option.label)
                                    .veraFont(selected ? .control : .body)
                                    .foregroundStyle(Dx.text)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                if selected {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 16, weight: .semibold))
                                        .foregroundStyle(Dx.accent)
                                        .accessibilityHidden(true)
                                }
                            }
                            .padding(.horizontal, VeraSpace.gutter)
                            .padding(.vertical, VeraSpace.md)
                            .frame(minHeight: 50)
                            .contentShape(.rect)
                        }
                        .buttonStyle(VeraPressStyle(scale: 0.982))
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }
                .padding(.bottom, VeraSpace.xxl)
            }
            .tellsSheetHeight()
        }
    }
}

/** Searchable language picker sheet (Audio, Second audio, Subtitle, Second subtitle) */
struct SettingLanguageSheet: View {
    @Environment(\.dismiss) private var dismiss
    var setting: Setting
    var onPick: (String) -> Void

    @State private var query = ""

    private var cleanQuery: String { query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
    private var hasNone: Bool { setting.options.contains { $0.value == "null" } }
    private var selectedCode: String? { Json.decode(setting.value) as? String }
    private var selectedOption: Setting.Option? {
        guard let code = selectedCode, !code.isEmpty else { return nil }
        if let found = setting.options.first(where: { $0.value == setting.value }) { return found }
        return Setting.Option(value: setting.value, label: SettingsCatalog.languageDisplayName(for: code))
    }

    private var commonOptions: [Setting.Option] {
        var byCode: [String: Setting.Option] = [:]
        for opt in setting.options {
            if let code = Json.decode(opt.value) as? String { byCode[code] = opt }
        }
        return SettingsCatalog.commonLanguageCodes.compactMap { byCode[$0] }
    }

    private var allLanguages: [Setting.Option] {
        setting.options.filter { $0.value != "null" }
    }

    private var filtered: [Setting.Option] {
        guard !cleanQuery.isEmpty else { return [] }
        return setting.options.filter { opt in
            let code = (Json.decode(opt.value) as? String)?.lowercased() ?? ""
            return opt.label.lowercased().contains(cleanQuery) || code.contains(cleanQuery)
        }
    }

    var body: some View {
        VeraSheet(title: SettingsCatalog.name(of: setting), detents: [.large]) {
            VStack(spacing: 0) {
                let about = SettingsCatalog.longText(of: setting)
                if !about.isEmpty {
                    Text(about)
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, VeraSpace.gutter)
                        .padding(.top, VeraSpace.sm)
                        .padding(.bottom, VeraSpace.md)
                }
                HStack(spacing: VeraSpace.sm) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundStyle(Dx.muted)
                        .accessibilityHidden(true)
                    TextField("Search languages…", text: $query)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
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
                .padding(.bottom, VeraSpace.md)

                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        if !cleanQuery.isEmpty {
                            if filtered.isEmpty {
                                Text("No languages match “\(query.trimmingCharacters(in: .whitespacesAndNewlines))”")
                                    .veraFont(.small)
                                    .foregroundStyle(Dx.muted)
                                    .padding(.horizontal, VeraSpace.gutter)
                                    .padding(.vertical, VeraSpace.xl)
                            } else {
                                ForEach(filtered, id: \.value) { opt in languageRow(opt) }
                            }
                        } else {
                            if hasNone {
                                languageRow(Setting.Option(value: "null", label: "None"))
                            }
                            if let selected = selectedOption,
                               let code = Json.decode(selected.value) as? String,
                               !SettingsCatalog.commonLanguageCodes.contains(code) {
                                sectionHeader("CURRENT")
                                languageRow(selected)
                            }
                            if !commonOptions.isEmpty {
                                sectionHeader("COMMON")
                                ForEach(commonOptions, id: \.value) { opt in languageRow(opt) }
                            }
                            sectionHeader("ALL LANGUAGES")
                            ForEach(allLanguages, id: \.value) { opt in languageRow(opt) }
                        }
                    }
                    .padding(.bottom, VeraSpace.xxl)
                }
                .scrollDismissesKeyboard(.interactively)
            }
        }
    }

    private func sectionHeader(_ text: String) -> some View {
        Text(text)
            .veraFont(.micro)
            .foregroundStyle(Dx.quiet)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.top, VeraSpace.md)
            .padding(.bottom, VeraSpace.xs)
            .accessibilityAddTraits(.isHeader)
    }

    private func languageRow(_ option: Setting.Option) -> some View {
        let selected = option.value == setting.value
        let code = Json.decode(option.value) as? String
        return Button {
            VeraHaptics.tick()
            onPick(option.value)
            dismiss()
        } label: {
            HStack(spacing: VeraSpace.md) {
                Text(option.label)
                    .veraFont(selected ? .control : .body)
                    .foregroundStyle(selected ? Dx.accent : Dx.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let code, !code.isEmpty {
                    Badge(text: code, tone: .quiet)
                }
                Image(systemName: "checkmark")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Dx.accent)
                    .opacity(selected ? 1 : 0)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.md)
            .frame(minHeight: 48)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.982))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/** Toggle explanation sheet: full description + live toggle */
struct SettingInfoSheet: View {
    var setting: Setting
    var blocked: String?
    var onToggle: (Bool) -> Void

    private var enabled: Bool { blocked == nil }

    var body: some View {
        VeraSheet(title: SettingsCatalog.name(of: setting), detents: [.medium, .large]) {
            ScrollView {
                VStack(alignment: .leading, spacing: VeraSpace.lg) {
                    let about = SettingsCatalog.longText(of: setting)
                    if !about.isEmpty {
                        Text(about)
                            .veraFont(.body)
                            .foregroundStyle(Dx.secondary)
                    }
                    HStack {
                        Text(blocked ?? (setting.isOn ? "On" : "Off"))
                            .veraFont(.control)
                            .foregroundStyle(enabled ? Dx.text : Dx.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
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
                    .padding(.horizontal, VeraSpace.lg)
                    .padding(.vertical, VeraSpace.md)
                    .background(Dx.raised, in: RoundedRectangle(cornerRadius: VeraRadius.sheet))
                    .overlay(RoundedRectangle(cornerRadius: VeraRadius.sheet).strokeBorder(Dx.hairline))
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.sm)
                .padding(.bottom, VeraSpace.xxl)
            }
            .tellsSheetHeight()
        }
    }
}

/** Typed setting sheet: stream words, AI model, or secret API key (hidden until Show; Clear asks first) */
struct SettingTextSheet: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    var setting: Setting
    var onSave: @MainActor (String) async -> Bool

    @State private var draft = ""
    @State private var reveal = false
    @State private var confirmClear = false
    @State private var saving = false
    @State private var problem: String?
    @FocusState private var typing: Bool

    private var isSecret: Bool { DxbiSettingsView.secret.contains(setting.key) }
    private var savedText: String { setting.textValue }
    private var trimmedDraft: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var trimmedSaved: String { savedText.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var placeholder: String {
        switch setting.key {
        case "veraStreamHide": "CAM, HEVC, 3D"
        case "veraStreamPrefer": "Remux, Atmos"
        case "veraAiModel": SettingsCatalog.defaultAiModel
        default: isSecret ? "Paste your key" : ""
        }
    }

    var body: some View {
        VeraSheet(title: SettingsCatalog.name(of: setting), detents: [.medium, .large]) {
            ScrollView {
                VStack(alignment: .leading, spacing: VeraSpace.lg) {
                    let about = SettingsCatalog.longText(of: setting)
                    if !about.isEmpty {
                        Text(about)
                            .veraFont(.small)
                            .foregroundStyle(Dx.muted)
                    }
                    if trimmedSaved.isEmpty && !setting.sharedBy.isEmpty {
                        Text("Using \(setting.sharedBy)'s key. Paste your own to use it instead.")
                            .veraFont(.small)
                            .foregroundStyle(Dx.secondary)
                    }
                    HStack(spacing: VeraSpace.sm) {
                        field
                            .disabled(saving)
                        if isSecret {
                            Button {
                                reveal.toggle()
                                typing = false
                            } label: {
                                Image(systemName: reveal ? "eye.slash" : "eye")
                                    .font(.system(size: 18))
                                    .foregroundStyle(Dx.muted)
                                    .frame(width: VeraSize.touch, height: VeraSize.touch)
                                    .contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .disabled(saving)
                            .accessibilityLabel(reveal ? "Hide key" : "Show key")
                        }
                    }
                    .veraField()

                    if let problem {
                        Text(problem)
                            .veraFont(.small)
                            .foregroundStyle(Dx.danger)
                    }

                    VStack(spacing: VeraSpace.sm) {
                        VeraButton(label: saving ? "Saving…" : "Save", kind: .primary, wide: true) {
                            if trimmedDraft.isEmpty && !trimmedSaved.isEmpty {
                                confirmClear = true
                            } else {
                                submit(trimmedDraft, clearing: false)
                            }
                        }
                        .disabled(saving || trimmedDraft == trimmedSaved)

                        if !trimmedSaved.isEmpty {
                            VeraButton(label: "Clear", kind: .destructive, wide: true) {
                                confirmClear = true
                            }
                            .disabled(saving)
                        }
                    }
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.sm)
                .padding(.bottom, VeraSpace.xxl)
            }
            .tellsSheetHeight()
            .scrollDismissesKeyboard(.interactively)
        }
        .interactiveDismissDisabled(saving)
        .onAppear { draft = savedText }
        .onChange(of: scenePhase) { _, phase in
            if isSecret, phase != .active { maskSecret() }
        }
        .onChange(of: stremio.profileWriteSession) { _, _ in clearSecret() }
        .onDisappear { clearSecret() }
        .alert("Clear \(SettingsCatalog.name(of: setting))?", isPresented: $confirmClear) {
            Button("Clear", role: .destructive) {
                submit("", clearing: true)
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(SettingsCatalog.clearWarning(of: setting))
        }
    }

    private func maskSecret() {
        reveal = false
        typing = false
    }

    private func clearSecret() {
        guard isSecret else { return }
        maskSecret()
        draft = ""
        confirmClear = false
    }

    private func submit(_ text: String, clearing: Bool) {
        guard !saving else { return }
        saving = true
        problem = nil
        Task {
            let ok = await onSave(text)
            saving = false
            if ok {
                dismiss()
            } else {
                problem = clearing ? "Couldn't clear this setting. Try again." : "Couldn't save this setting. Try again."
            }
        }
    }

    private var field: some View {
        Group {
            if !isSecret {
                TextField(placeholder, text: $draft)
                    .focused($typing)
            } else if reveal, scenePhase == .active {
                Text(verbatim: draft.isEmpty ? placeholder : draft)
                    .foregroundStyle(draft.isEmpty ? Dx.quiet : Dx.text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.disabled)
                    .privacySensitive()
            } else {
                SecureField(placeholder, text: $draft)
                    .focused($typing)
                    .privacySensitive()
            }
        }
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
    }
}

/** Streaming server sheet (for torrents on the network) */
struct StreamingServerSheet: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss

    var session: ProfileWriteSession
    @State private var url = ""

    private var savedUrl: String {
        (stremio.stremioSettingValue("streamingServerUrl") as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    }

    private var serverState: String {
        stremio.streamingServer?.string("state") ?? ""
    }

    var body: some View {
        VeraSheet(title: "Streaming server", detents: [.medium, .large]) {
            ScrollView {
                VStack(alignment: .leading, spacing: VeraSpace.lg) {
                    Text(verbatim: "For torrents. Vera on a computer on your network runs one, at http://<its address>:11470/. Debrid streams don't need one.")
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                    if !savedUrl.isEmpty {
                        HStack(spacing: VeraSpace.sm) {
                            Circle()
                                .fill(serverState == "Ready" ? Dx.ok : serverState == "Loading" ? Dx.muted : Dx.warn)
                                .frame(width: 8, height: 8)
                            Text(serverState == "Ready" ? "Connected" : serverState == "Loading" ? "Checking…" : "Not answering")
                                .veraFont(.small)
                                .foregroundStyle(Dx.secondary)
                        }
                    }
                    TextField(
                        "Streaming server URL",
                        text: $url,
                        prompt: Text(verbatim: "http://192.168.1.10:11470/").foregroundStyle(Dx.quiet)
                    )
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .veraField()

                    VStack(spacing: VeraSpace.sm) {
                        VeraButton(label: "Save", kind: .primary, wide: true) {
                            stremio.setStremioSetting(
                                "streamingServerUrl",
                                value: url.trimmingCharacters(in: .whitespacesAndNewlines),
                                expectedSession: session
                            )
                            dismiss()
                        }
                        .disabled(url.trimmingCharacters(in: .whitespacesAndNewlines) == savedUrl)

                        if !savedUrl.isEmpty && serverState == "Err" {
                            VeraButton(label: "Retry", wide: true) {
                                guard stremio.canWriteProfile(for: session) else {
                                    dismiss()
                                    return
                                }
                                stremio.reloadStreamingServer()
                            }
                        }
                    }
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.sm)
                .padding(.bottom, VeraSpace.xxl)
            }
            .tellsSheetHeight()
            .scrollDismissesKeyboard(.interactively)
        }
        .onAppear {
            url = savedUrl
            stremio.reloadStreamingServer()
        }
        .onChange(of: stremio.profileWriteSession) { _, _ in dismiss() }
    }
}
