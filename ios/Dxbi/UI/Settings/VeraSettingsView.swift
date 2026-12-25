import SwiftUI

/** Vera settings: the same list the TV shows */
struct DxbiSettingsView: View {
    @Environment(Stremio.self) private var stremio
    @State private var settings: [Setting]?

    /** How Stremio's page looks: the app's own screens don't use these */
    private static let webOnly: Set<String> = [
        "liteMode", "builtInTheme", "previews", "ratings", "animeTitles", "wideContinue", "librarySort", "trailers",
        "addonTools", "posterAccent", "crispPosters", "streamTools", "streamRows", "splash", "introSound",
        "uiSounds", "focusColour", "videoRowsOnly", "newEpisodes", "accent", "tvTorrents", "veraUpNextCard",
        "trailerDelay",
        "veraVectorMoods", "veraVectorMoreLike", "veraSkipCredits",
    ]

    var body: some View {
        VeraList {
            if let settings {
                let groups = settings.reduce(into: [String]()) { if !$0.contains($1.group) { $0.append($1.group) } }
                ForEach(groups, id: \.self) { group in
                    VeraSection(group.isEmpty ? "General" : group) {
                        ForEach(settings.filter { $0.group == group }) { s in SettingRow(setting: s) { json in save(s, json) } }
                    }
                }
            } else {
                Loading()
            }
        }
        .navigationTitle("Vera Settings")
        .task { settings = await stremio.settings().filter { !Self.webOnly.contains($0.key) } }
    }

    private func save(_ s: Setting, _ json: String) {
        if let i = settings?.firstIndex(where: { $0.key == s.key }) { settings?[i].value = json }
        Task { await stremio.saveSetting(s.key, json: json) }
    }
}

private struct SettingRow: View {
    var setting: Setting
    var onChange: (String) -> Void
    /** What's typed and not saved yet (nil: nothing typed, the row shows the saved value) */
    @State private var draft: String?
    @State private var reveal = false
    @FocusState private var typing: Box?

    private enum Box { case dots, plain }

    /** API keys: dots unless the eye is pressed */
    private static let secret: Set<String> = ["tmdbKey", "tvdbKey", "mdblistKey", "veraOpenRouterKey"]
    private var isSecret: Bool { Self.secret.contains(setting.key) }

    /** Saves what was typed. An emptied key is cleared only by Return: leaving the row keeps the old one. */
    private func commit(returned: Bool = false) {
        guard let typed = draft?.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
        draft = nil
        if typed == setting.textValue || (typed.isEmpty && isSecret && !returned) { return }
        onChange(Json.encode(typed))
    }

    private var field: some View {
        let hint = setting.sharedBy.isEmpty || !setting.textValue.isEmpty ? "Not set" : "Shared by " + setting.sharedBy
        let text = Binding(get: { draft ?? setting.textValue }, set: { draft = $0 })
        let dots = isSecret && !reveal
        // Both boxes stay in place, so the eye only moves the cursor between them: swapping one for the other
        // would close the keyboard and save a half-typed key
        return ZStack {
            if isSecret {
                SecureField(hint, text: text)
                    .focused($typing, equals: .dots)
                    .opacity(dots ? 1 : 0).allowsHitTesting(dots).accessibilityHidden(!dots)
            }
            TextField(hint, text: text)
                .focused($typing, equals: .plain)
                .opacity(dots ? 0 : 1).allowsHitTesting(!dots).accessibilityHidden(dots)
        }
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
        .onSubmit { commit(returned: true) }
        .onChange(of: typing) { _, now in
            guard now == nil else { return }
            // Moving between the two boxes can pass through "neither" for a moment: only a real leave saves
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(200))
                if typing == nil { commit() }
            }
        }
        .onDisappear { commit() }
    }

    private func toggleReveal() {
        reveal.toggle()
        if typing != nil { typing = reveal ? .plain : .dots }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: VeraSpace.xs) {
            switch setting.type {
            case "toggle":
                Toggle(setting.label, isOn: Binding(get: { setting.isOn }, set: { onChange($0 ? "true" : "false") }))
                    .tint(Dx.accent)
            case "select":
                Picker(setting.label, selection: Binding(get: { setting.value }, set: { onChange($0) })) {
                    ForEach(setting.options, id: \.value) { Text($0.label).tag($0.value) }
                }
            default:
                Text(setting.label)
                HStack {
                    field
                    if isSecret {
                        Button { toggleReveal() } label: { Image(systemName: reveal ? "eye.slash" : "eye").foregroundStyle(Dx.muted) }
                            .buttonStyle(.borderless)
                            .accessibilityLabel(reveal ? "Hide key" : "Show key")
                    }
                }
            }
            if !setting.description.isEmpty {
                Text(setting.description).veraFont(.meta).foregroundStyle(Dx.muted)
            }
        }
    }
}
