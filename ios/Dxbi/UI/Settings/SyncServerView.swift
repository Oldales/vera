import SwiftUI

/** Sync server settings: built-in default, custom https:// URL with mandatory warning, or local-only */
struct VeraSyncServerView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss

    @State private var url = ""
    @State private var stored = ""
    @State private var builtIn = ""
    @State private var active = ""
    @State private var full = ""
    @State private var problem = ""
    @State private var loading = true
    @State private var loadFailed = false
    @State private var edited = false
    @State private var busy = false
    @State private var confirmCustom = false
    @State private var pendingUrl = ""
    @State private var pendingGeneration = 0
    @State private var pendingViewerTag: String?
    @State private var loadSeq = 0

    private var needsGate: Bool {
        stremio.viewer == nil || (stremio.viewer?.kids == true && !stremio.profilesLane.kidsUnlocked)
    }

    private var sessionKey: String {
        "\(stremio.profilesLane.generation):\(stremio.veraTag(stremio.viewer) ?? "")"
    }

    private var trimmedUrl: String { url.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var trimmedStored: String { stored.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var summaryText: String {
        if !active.isEmpty { return "Active: \(active)" }
        if !builtIn.isEmpty { return "Sync is currently off. Leave blank to use the built-in default." }
        return "No built-in sync server is configured. Enter your self-hosted https:// URL to enable sync."
    }

    private var statusBadge: (label: String, ok: Bool) {
        if stored.caseInsensitiveCompare("off") == .orderedSame { return ("Off", false) }
        if !full.isEmpty { return ("Full", false) }
        if !stored.isEmpty { return ("Custom", true) }
        if !active.isEmpty { return ("Default", true) }
        return ("Local only", false)
    }

    var body: some View {
        Group {
            if needsGate {
                KidsPinGateView(
                    reason: "Sync server settings need the parental PIN.",
                    onUnlocked: { Task { await load() } },
                    onCancel: { dismiss() }
                )
            } else {
                content
            }
        }
        .navigationTitle("Sync server")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(busy)
        .task(id: sessionKey) {
            resetForSession()
            guard !needsGate else { return }
            await load()
        }
        .onChange(of: stremio.profilesLane.generation) { _, _ in resetForSession() }
        .onChange(of: stremio.veraTag(stremio.viewer)) { _, _ in resetForSession() }
        .alert("Custom sync server", isPresented: $confirmCustom) {
            Button("Use this server") {
                saveUrl(pendingUrl, generation: pendingGeneration, viewerTag: pendingViewerTag)
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Warning: Vera sends your Stremio session token to your sync server to verify your account. Only enter a server you run yourself or completely trust.")
        }
    }

    private var content: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: VeraSpace.lg) {
                if loading && active.isEmpty && builtIn.isEmpty && stored.isEmpty && problem.isEmpty {
                    Loading(text: "Checking sync server…")
                } else if loadFailed {
                    // (nothing is known: no status, and no field that would look like the default)
                    ReachFailure(title: "Vera isn't ready yet", text: "Your sync server couldn't be read. Try again in a moment.") {
                        Task { await load() }
                    }
                } else {
                    HStack(spacing: VeraSpace.sm) {
                        SettingsStatusChip(label: statusBadge.label, ok: statusBadge.ok)
                        Spacer()
                    }

                    Text(summaryText)
                        .veraFont(.body)
                        .foregroundStyle(Dx.secondary)

                    if !full.isEmpty {
                        Text(full)
                            .veraFont(.small)
                            .foregroundStyle(Dx.danger)
                    }

                    VStack(alignment: .leading, spacing: VeraSpace.xs) {
                        Text("Sync server URL")
                            .veraFont(.label)
                            .foregroundStyle(Dx.muted)
                        TextField(
                            "Sync server URL",
                            text: Binding(
                                get: { url },
                                set: { next in
                                    url = next
                                    edited = true
                                    problem = ""
                                }
                            ),
                            prompt: Text(verbatim: "https://your-sync.workers.dev/sync").foregroundStyle(Dx.quiet)
                        )
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .disabled(busy || loading)
                            .veraField()
                    }

                    if !problem.isEmpty {
                        Text(problem)
                            .veraFont(.small)
                            .foregroundStyle(Dx.danger)
                    }

                    VStack(spacing: VeraSpace.sm) {
                        VeraButton(label: busy ? "Saving…" : "Save", kind: .primary, wide: true) {
                            submit()
                        }
                        .disabled(busy || loading || trimmedUrl == trimmedStored)

                        if !stored.isEmpty {
                            VeraButton(label: "Use default", wide: true) {
                                resetUrl()
                            }
                            .disabled(busy || loading)
                        }
                    }

                    Text(verbatim: "Leave blank to use the built-in default, enter off for local-only use, or enter a self-hosted https:// Worker URL.")
                        .veraFont(.meta)
                        .foregroundStyle(Dx.quiet)
                }
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.top, VeraSpace.lg)
            .padding(.bottom, VeraSpace.xxxl)
            .frame(maxWidth: 680, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .screenBackground()
    }

    private func resetForSession() {
        confirmCustom = false
        pendingUrl = ""
        pendingGeneration = 0
        pendingViewerTag = nil
        url = ""
        stored = ""
        builtIn = ""
        active = ""
        full = ""
        problem = ""
        edited = false
        busy = false
        loading = true
        loadFailed = false
        loadSeq += 1
    }

    private func load() async {
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        loadSeq += 1
        let seq = loadSeq
        loading = true
        loadFailed = false
        problem = ""
        let result = await stremio.veraSyncServer("show")
        guard stremio.sameProfileSession(gen, viewerTag: whoTag), loadSeq == seq else { return }
        loading = false
        loadFailed = result == nil
        if let result {
            stored = result.string("stored")
            builtIn = result.string("builtIn")
            active = result.string("active")
            full = result.string("full")
            if !edited { url = stored }
            syncLaneState()
        }
    }

    private func submit() {
        let trimmed = trimmedUrl
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        if trimmed.isEmpty || trimmed.caseInsensitiveCompare("off") == .orderedSame {
            saveUrl(trimmed, generation: gen, viewerTag: whoTag)
        } else if !trimmed.lowercased().hasPrefix("https://") {
            problem = "Sync server URL must use https://."
        } else {
            pendingUrl = trimmed
            pendingGeneration = gen
            pendingViewerTag = whoTag
            confirmCustom = true
        }
    }

    private func saveUrl(_ value: String, generation gen: Int, viewerTag whoTag: String?) {
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        busy = true
        problem = ""
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let result = await stremio.veraSyncServer("save", value)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            busy = false
            if result?.bool("saved") == true {
                stored = result?.string("stored") ?? ""
                active = result?.string("active") ?? ""
                full = result?.string("full") ?? ""
                url = stored
                edited = false
                syncLaneState()
                dismiss()
            } else {
                let err = result?.string("error") ?? ""
                problem = err.isEmpty ? "Could not save sync server." : err
            }
        }
    }

    private func resetUrl() {
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        busy = true
        problem = ""
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let result = await stremio.veraSyncServer("reset")
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            busy = false
            if result?.bool("saved") == true {
                stored = result?.string("stored") ?? ""
                active = result?.string("active") ?? ""
                full = result?.string("full") ?? ""
                url = stored
                edited = false
                syncLaneState()
                dismiss()
            } else {
                let err = result?.string("error") ?? ""
                problem = err.isEmpty ? "Could not update sync server." : err
            }
        }
    }

    private func syncLaneState() {
        stremio.profilesLane.syncServerStored = stored
        stremio.profilesLane.syncServerBuiltIn = builtIn
        stremio.profilesLane.syncServerActive = active
        stremio.profilesLane.syncServerFull = full
    }
}
