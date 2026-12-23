import SwiftUI

/** The first screen until they sign in (or choose to go without an account) */
struct WelcomeView: View {
    @Environment(Stremio.self) private var stremio
    @State private var email = ""
    @State private var password = ""
    @State private var busy = false
    @State private var problem: String?

    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                Logo(size: 84).padding(.top, 80)
                Text("Sign in with your Stremio account.\nYour addons, library and progress come with it.")
                    .multilineTextAlignment(.center)
                    .foregroundStyle(Dx.muted)
                VStack(spacing: 12) {
                    TextField("Email", text: $email)
                        .textContentType(.username)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .padding(16)
                        .dxGlass(in: .rect(cornerRadius: 18))
                    SecureField("Password", text: $password)
                        .textContentType(.password)
                        .padding(16)
                        .dxGlass(in: .rect(cornerRadius: 18))
                        .onSubmit(signIn)
                }
                .padding(.top, 20)
                if let problem { Text(problem).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center) }
                PrimaryPill(label: busy ? "Signing In…" : "Sign In", icon: "person.fill") { signIn() }
                    .disabled(busy || email.isEmpty || password.isEmpty || !stremio.ready)
                if !stremio.ready {
                    Label("Starting Stremio…", systemImage: "hourglass").font(.footnote).foregroundStyle(Dx.faint)
                }
                Button("Continue Without an Account") { continueAsGuest() }
                    .disabled(busy)
                    .font(.subheadline.weight(.semibold))
                    .padding(.top, 6)
                Link("Create a Stremio account", destination: URL(string: "https://www.stremio.com/register")!)
                    .font(.footnote)
                    .foregroundStyle(Dx.muted)
            }
            .frame(maxWidth: 420)
            .padding(.horizontal, 28)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(
            LinearGradient(colors: [Dx.accent.opacity(0.25), .black, .black], startPoint: .top, endPoint: .bottom).ignoresSafeArea()
        )
    }

    private func signIn() {
        busy = true
        problem = nil
        Task {
            problem = await stremio.signIn(email: email.trimmingCharacters(in: .whitespaces), password: password)
            busy = false
        }
    }

    private func continueAsGuest() {
        busy = true
        problem = nil
        Task {
            problem = await stremio.continueAsGuest()
            busy = false
        }
    }
}

/** Profile: the account, addons, settings, Customise Home */
struct AccountView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @State private var veraWho = false

    var body: some View {
        @Bindable var stremio = stremio
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 14) {
                        Avatar(email: stremio.account?.email).scaleEffect(1.6).frame(width: 52, height: 52)
                        VStack(alignment: .leading) {
                            Text(stremio.account?.email ?? "Not signed in").font(.headline)
                            Text(stremio.account?.signedIn == true ? "Stremio account" : "Using Vera without an account").font(.footnote).foregroundStyle(Dx.muted)
                        }
                    }
                    .padding(.vertical, 6)
                }
                Section {
                    Button { veraWho = true } label: { Label("Who's Watching?", systemImage: "person.2.fill") }
                }
                Section {
                    if stremio.viewer?.kids == false {
                        NavigationLink { AddonsView() } label: { Label("Addons", systemImage: "puzzlepiece.extension.fill") }
                    }
                    if stremio.veraMayOpenDownloads {
                        NavigationLink { DownloadsView() } label: { Label("Downloads", systemImage: "arrow.down.circle.fill") }
                    }
                    NavigationLink { StatsView() } label: { Label("Your Stats", systemImage: "chart.bar.fill") }
                    if stremio.viewer?.kids == false {
                        NavigationLink { CustomiseHomeView() } label: { Label("Customise Home", systemImage: "square.stack.3d.up.fill") }
                        NavigationLink { DxbiSettingsView() } label: { Label("Vera Settings", systemImage: "slider.horizontal.3") }
                        NavigationLink { VeraSyncServerView() } label: { Label("Sync server", systemImage: "icloud") }
                        NavigationLink { VeraSyncVaultView() } label: { Label("Encrypted API-key sync", systemImage: "key") }
                        NavigationLink { VeraDeleteDataView() } label: { Label("Delete my data", systemImage: "trash") }
                    }
                    NavigationLink { PlaybackSettingsView() } label: { Label("Playback", systemImage: "play.rectangle.fill") }
                }
                Section {
                    NavigationLink { ReportView() } label: { Label("Report a Problem", systemImage: "exclamationmark.bubble.fill") }
                }
                Section {
                    if stremio.account?.signedIn == true {
                        if stremio.viewer?.kids == false {
                            Button("Sign Out", role: .destructive) {
                                stremio.signOut()
                                dismiss()
                            }
                        }
                    } else if stremio.viewer?.kids == false {
                        Button("Sign In") {
                            stremio.guest = false
                            dismiss()
                        }
                    }
                } footer: {
                    Text("Vera \(Page.version) · Not affiliated with Stremio.")
                }
            }
            .navigationTitle("Profile")
            .fullScreenCover(isPresented: $veraWho) { WhoIsWatchingView { veraWho = false }.environment(stremio) }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done", systemImage: "checkmark") { dismiss() } }
            }
        }
    }
}

// MARK: - Addons

struct AddonsView: View {
    @Environment(Stremio.self) private var stremio
    @State private var list = "installed"
    @State private var link = ""
    @State private var busy: String?

    var body: some View {
        List {
            Section {
                Picker("List", selection: $list) {
                    Text("Installed").tag("installed")
                    Text("Official").tag("official")
                    Text("Community").tag("community")
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
            }
            if list == "installed" {
                Section("Add from a link") {
                    HStack {
                        TextField("https://…/manifest.json", text: $link)
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        Button("Install") { act("link") { await stremio.install(link: link) } }
                            .disabled(link.isEmpty || busy != nil)
                    }
                }
            }
            Section {
                let addons = list == "installed" ? stremio.installedAddons : stremio.remoteAddons
                if list != "installed" && stremio.remoteAddonsLoading && addons.isEmpty { ProgressView() }
                ForEach(addons) { addon in row(addon) }
            }
        }
        .navigationTitle("Addons")
        .onAppear { stremio.loadAddons() }
        .onChange(of: list) { _, l in if l != "installed" { stremio.loadRemoteAddons(l) } }
    }

    private func row(_ addon: Addon) -> some View {
        let installed = addon.installed || stremio.installedAddons.contains { $0.transportUrl == addon.transportUrl }
        return HStack(spacing: 12) {
            AsyncImage(url: URL(string: addon.logo ?? "")) { phase in
                if let i = phase.image { i.resizable().scaledToFit() } else { Image(systemName: "puzzlepiece.extension").foregroundStyle(Dx.muted) }
            }
            .frame(width: 40, height: 40)
            .background(Dx.raised, in: .rect(cornerRadius: 10))
            VStack(alignment: .leading, spacing: 2) {
                Text(addon.name).font(.headline)
                Text(addon.description).font(.footnote).foregroundStyle(Dx.muted).lineLimit(2)
            }
            Spacer()
            if busy == addon.transportUrl {
                ProgressView()
            } else if installed {
                Menu {
                    if addon.configurable, let url = addon.configureURL { Link(destination: url) { Label("Configure", systemImage: "gearshape") } }
                    if !addon.isProtected {
                        Button(role: .destructive) { act(addon.transportUrl) { await stremio.uninstall(addon) } } label: { Label("Uninstall", systemImage: "trash") }
                    }
                } label: { Image(systemName: "ellipsis.circle").font(.title3) }
            } else {
                Button("Get") { act(addon.transportUrl) { await stremio.install(addon) } }
                    .dxGlassButton()
                    .font(.subheadline.weight(.bold))
            }
        }
    }

    private func act(_ key: String, _ work: @escaping () async -> String?) {
        busy = key
        Task {
            let problem = await work()
            busy = nil
            if let problem { stremio.show(problem) } else if key == "link" { link = ""; stremio.show("Installed") }
            stremio.loadAddons()
        }
    }
}

// MARK: - Settings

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
        List {
            if let settings {
                let groups = settings.reduce(into: [String]()) { if !$0.contains($1.group) { $0.append($1.group) } }
                ForEach(groups, id: \.self) { group in
                    Section(group.isEmpty ? "General" : group) {
                        ForEach(settings.filter { $0.group == group }) { s in SettingRow(setting: s) { json in save(s, json) } }
                    }
                }
            } else {
                ProgressView()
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
        VStack(alignment: .leading, spacing: 4) {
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
                Text(setting.description).font(.footnote).foregroundStyle(Dx.muted)
            }
        }
    }
}

/** Delete my data: everything the sync server keeps for this account (the wording is the shared plugin's) */
struct VeraDeleteDataView: View {
    @Environment(Stremio.self) private var stremio
    @State private var about = ""
    @State private var account = ""
    @State private var problem = ""
    @State private var done = ""
    @State private var busy = false
    @State private var confirming = false

    var body: some View {
        Form {
            Section {
                if !done.isEmpty {
                    Text(done)
                } else {
                    if !about.isEmpty { Text(about) }
                    if !problem.isEmpty { Text(problem).foregroundStyle(.red).font(.footnote) }
                    Button(busy ? "Deleting…" : "Delete my data", role: .destructive) { confirming = true }
                        .disabled(busy || account.isEmpty)
                }
            }
        }
        .navigationTitle("Delete my data")
        .navigationBarBackButtonHidden(busy)
        .alert("Delete my data?", isPresented: $confirming) {
            Button("Delete", role: .destructive) { deleteNow() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This can't be undone.")
        }
        .task {
            let result = await stremio.veraDeleteData("show")
            about = result?.string("text") ?? ""
            account = result?.string("account") ?? ""
            problem = result == nil ? "Vera isn't ready yet. Try again in a moment." : (result?.string("error") ?? "")
        }
    }

    private func deleteNow() {
        busy = true
        problem = ""
        Task {
            let result = await stremio.veraDeleteData("delete", account)
            busy = false
            if result?.bool("deleted") == true {
                done = result?.string("text") ?? "Your data is deleted from the sync server."
            } else {
                let error = result?.string("error") ?? ""
                problem = error.isEmpty ? "Vera didn't hear back. Check Cloud sync, then try again." : error
            }
        }
    }
}

/** Sync server settings: built-in default, custom https:// URL with mandatory warning, or local-only */
struct VeraSyncServerView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @State private var url = ""
    @State private var stored = ""
    @State private var active = ""
    @State private var problem = ""
    @State private var busy = false
    @State private var confirmCustom = false
    @State private var pendingUrl = ""
    @State private var full = ""

    var body: some View {
        Form {
            Section {
                if !full.isEmpty { Text(full).font(.footnote).foregroundStyle(.red) }
                Text(active.isEmpty ? "Sync is currently off or local-only. Leave blank to use the built-in default, or enter your self-hosted https:// URL." : "Active: \(active)")
                    .font(.footnote)
                    .foregroundStyle(Dx.muted)
                TextField("https://your-sync.workers.dev/sync", text: $url)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                if !problem.isEmpty { Text(problem).foregroundStyle(.red).font(.footnote) }
                Button(busy ? "Saving…" : "Save") {
                    let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
                    if trimmed.isEmpty || trimmed.lowercased() == "off" {
                        saveUrl(trimmed)
                    } else if !trimmed.lowercased().hasPrefix("https://") {
                        problem = "Sync server URL must use https://."
                    } else {
                        pendingUrl = trimmed
                        confirmCustom = true
                    }
                }
                .disabled(busy || url.trimmingCharacters(in: .whitespacesAndNewlines) == stored.trimmingCharacters(in: .whitespacesAndNewlines))
                if !stored.isEmpty {
                    Button("Use default") { resetUrl() }
                        .disabled(busy)
                }
            }
            .disabled(busy)
        }
        .navigationTitle("Sync server")
        .alert("Custom sync server", isPresented: $confirmCustom) {
            Button("Use this server") { saveUrl(pendingUrl) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Warning: Vera sends your Stremio session token to your sync server to verify your account. Only enter a server you run yourself or completely trust.")
        }
        .task {
            if let result = await stremio.veraSyncServer("show") {
                stored = result.string("stored")
                url = stored
                active = result.string("active")
                full = result.string("full")
            }
        }
    }

    private func saveUrl(_ value: String) {
        busy = true
        problem = ""
        Task {
            let result = await stremio.veraSyncServer("save", value)
            busy = false
            if result?.bool("saved") == true {
                stored = result?.string("stored") ?? ""
                active = result?.string("active") ?? ""
                dismiss()
            } else {
                problem = result?.string("error") ?? "Could not save sync server."
            }
        }
    }

    private func resetUrl() {
        busy = true
        problem = ""
        Task {
            let result = await stremio.veraSyncServer("reset")
            busy = false
            if result?.bool("saved") == true {
                stored = result?.string("stored") ?? ""
                url = stored
                active = result?.string("active") ?? ""
                dismiss()
            } else {
                problem = result?.string("error") ?? "Could not reset sync server."
            }
        }
    }
}

/** Stremio's own player settings, and where videos play */
struct PlaybackSettingsView: View {
    @Environment(Stremio.self) private var stremio
    @State private var server = ""

    var body: some View {
        @Bindable var stremio = stremio
        let settings = stremio.profileSettings
        List {
            if stremio.viewer?.kids == false {
                Section {
                    Picker("Play videos in", selection: $stremio.otherApp) {
                        Text("Vera").tag(String?.none)
                        ForEach(OtherApp.all) { app in Text(app.name + (app.installed ? "" : " (not installed)")).tag(String?.some(app.id)) }
                    }
                } footer: {
                    Text("Vera's player plays almost anything. Another app keeps no watch progress in Stremio.")
                }
            }
            Section("Languages") {
                LanguagePicker(title: "Audio", value: settings.string("audioLanguage")) { stremio.updateSettings(["audioLanguage": $0]) }
                LanguagePicker(title: "Subtitles", value: settings.string("subtitlesLanguage")) { stremio.updateSettings(["subtitlesLanguage": $0]) }
            }
            if stremio.viewer?.kids == false {
                Section {
                    TextField("http://192.168.1.10:11470", text: $server)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .onSubmit { stremio.updateSettings(["streamingServerUrl": server]) }
                        .onAppear { server = settings.string("streamingServerUrl") }
                } header: {
                    Text("Streaming server")
                } footer: {
                    Text("Torrents need Stremio (or Vera) running on a computer: put its address here. Debrid streams play without one.")
                }
            }
        }
        .navigationTitle("Playback")
    }
}

private struct LanguagePicker: View {
    var title: String
    var value: String
    var onPick: (String) -> Void
    private static let languages: [(String, String)] = [
        ("eng", "English"), ("spa", "Spanish"), ("fre", "French"), ("ger", "German"), ("ita", "Italian"), ("por", "Portuguese"),
        ("ara", "Arabic"), ("urd", "Urdu"), ("hin", "Hindi"), ("tur", "Turkish"), ("rus", "Russian"), ("jpn", "Japanese"),
        ("kor", "Korean"), ("chi", "Chinese"), ("dut", "Dutch"), ("pol", "Polish"), ("swe", "Swedish"), ("per", "Persian"),
    ]
    var body: some View {
        Picker(title, selection: Binding(get: { value }, set: onPick)) {
            if !Self.languages.contains(where: { $0.0 == value }) { Text(value.isEmpty ? "Default" : value).tag(value) }
            ForEach(Self.languages, id: \.0) { Text($0.1).tag($0.0) }
        }
    }
}

/** Customise Home: which catalog rows show, and in what order */
struct CustomiseHomeView: View {
    @Environment(Stremio.self) private var stremio
    @State private var keys: [String] = []
    @State private var hidden: Set<String> = []

    var body: some View {
        let byKey = Dictionary(stremio.allRows.map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        List {
            Section {
                ForEach(keys, id: \.self) { key in
                    if let row = byKey[key] {
                        Toggle(isOn: Binding(get: { !hidden.contains(key) }, set: { on in if on { hidden.remove(key) } else { hidden.insert(key) }; save() })) {
                            VStack(alignment: .leading) {
                                Text(stremio.layout.names[key] ?? row.heading)
                                Text(row.addon).font(.footnote).foregroundStyle(Dx.muted)
                            }
                        }
                    }
                }
                .onMove { from, to in keys.move(fromOffsets: from, toOffset: to); save() }
                .tint(Dx.accent)
            } footer: {
                Text("Drag to reorder. Vera saves this to your profile, so your other devices follow it.")
            }
        }
        .environment(\.editMode, .constant(.active))
        .navigationTitle("Customise Home")
        .onAppear {
            let all = stremio.allRows.map(\.key)
            keys = stremio.layout.order.filter(all.contains) + all.filter { !stremio.layout.order.contains($0) }
            hidden = stremio.layout.hidden
        }
    }

    private func save() {
        var layout = stremio.layout
        layout.order = keys
        layout.hidden = hidden
        stremio.saveLayout(layout)
    }
}
