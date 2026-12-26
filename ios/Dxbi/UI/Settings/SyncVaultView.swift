import SwiftUI
import UIKit
import UniformTypeIdentifiers

/** Encrypted API-key sync: local recovery key (never sent to Cloudflare, never logged), local-only expiring copy, Start over */
struct VeraSyncVaultView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss

    @State private var key = ""
    @State private var account = ""
    @State private var problem = ""
    @State private var note = ""
    @State private var reveal = false
    @State private var loading = true
    @State private var edited = false
    @State private var busy = false
    @State private var confirmStartOver = false
    @State private var viewToken = 0
    @FocusState private var typing: Box?

    private enum Box { case dots, plain }

    private var needsGate: Bool {
        stremio.viewer == nil || (stremio.viewer?.kids == true && !stremio.profilesLane.kidsUnlocked)
    }

    private var sessionKey: String {
        "\(stremio.profilesLane.generation):\(stremio.veraTag(stremio.viewer) ?? "")"
    }

    private var trimmedKey: String { key.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        Group {
            if needsGate {
                KidsPinGateView(
                    reason: "Encrypted API-key sync needs the parental PIN.",
                    onUnlocked: { Task { await load() } },
                    onCancel: { dismiss() }
                )
            } else {
                content
            }
        }
        .navigationTitle("Encrypted API-key sync")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(busy)
        .task(id: sessionKey) {
            clearSensitiveState()
            guard !needsGate else { return }
            await load()
        }
        .onChange(of: stremio.profilesLane.generation) { _, _ in clearSensitiveState() }
        .onChange(of: stremio.veraTag(stremio.viewer)) { _, _ in clearSensitiveState() }
        .onDisappear { clearSensitiveState() }
        .alert("Start over with a new recovery key?", isPresented: $confirmStartOver) {
            Button("Start over", role: .destructive) { startOver() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The old key stops working on every device. API keys saved on this phone are kept; any others have to be typed again. You then enter the new key on your other devices.")
        }
    }

    private var content: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: VeraSpace.lg) {
                Text("Create a recovery key on your first device, keep a safe copy, then enter it on your other devices. Cloudflare never receives it. Losing every copy means re-entering your API keys.")
                    .veraFont(.body)
                    .foregroundStyle(Dx.secondary)

                if loading && key.isEmpty && problem.isEmpty {
                    Loading(text: "Checking key sync…")
                } else {
                    VStack(alignment: .leading, spacing: VeraSpace.xs) {
                        Text("Recovery key")
                            .veraFont(.label)
                            .foregroundStyle(Dx.muted)
                        HStack(spacing: VeraSpace.sm) {
                            keyField
                                .disabled(busy || loading)
                            Button {
                                reveal.toggle()
                                if typing != nil { typing = reveal ? .plain : .dots }
                            } label: {
                                Image(systemName: reveal ? "eye.slash" : "eye")
                                    .font(.system(size: 18))
                                    .foregroundStyle(Dx.muted)
                                    .frame(width: VeraSize.touch, height: VeraSize.touch)
                                    .contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .disabled(busy || loading)
                            .accessibilityLabel(reveal ? "Hide recovery key" : "Show recovery key")
                        }
                        .veraField()
                    }

                    if !problem.isEmpty {
                        Text(problem)
                            .veraFont(.small)
                            .foregroundStyle(Dx.danger)
                    }
                    if !note.isEmpty {
                        Text(note)
                            .veraFont(.small)
                            .foregroundStyle(Dx.text)
                    }

                    VStack(spacing: VeraSpace.sm) {
                        VeraButton(label: busy ? "Saving…" : "Save", kind: .primary, wide: true) {
                            save()
                        }
                        .disabled(busy || loading || trimmedKey.isEmpty)

                        if trimmedKey.isEmpty {
                            VeraButton(label: "Create key", icon: "key", wide: true) {
                                generate()
                            }
                            .disabled(busy || loading)
                        } else {
                            VeraButton(label: "Copy", icon: "doc.on.doc", wide: true) {
                                copySensitiveKey(trimmedKey)
                            }
                            .disabled(busy || loading)
                        }

                        VeraButton(label: "Lost the key? Start over", kind: .destructive, wide: true) {
                            confirmStartOver = true
                        }
                        .disabled(busy || loading)
                    }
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

    private var keyField: some View {
        let dots = !reveal
        let binding = Binding(
            get: { key },
            set: { next in
                key = next
                edited = true
                problem = ""
            }
        )
        return ZStack {
            SecureField("Recovery key", text: binding)
                .focused($typing, equals: .dots)
                .privacySensitive()
                .opacity(dots ? 1 : 0)
                .allowsHitTesting(dots)
                .accessibilityHidden(!dots)
            TextField("Recovery key", text: binding)
                .focused($typing, equals: .plain)
                .privacySensitive()
                .opacity(dots ? 0 : 1)
                .allowsHitTesting(!dots)
                .accessibilityHidden(dots)
        }
        .textInputAutocapitalization(.never)
        .autocorrectionDisabled()
    }

    private func clearSensitiveState() {
        confirmStartOver = false
        key = ""
        account = ""
        problem = ""
        note = ""
        reveal = false
        edited = false
        busy = false
        loading = true
        viewToken += 1
    }

    private func load() async {
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        let token = viewToken
        loading = true
        problem = ""
        let result = await stremio.veraSyncVault("show")
        guard viewToken == token, stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        loading = false
        if let result {
            let loadedKey = result.string("key")
            if !edited { key = loadedKey }
            account = result.string("account")
            problem = result.string("error")
            stremio.profilesLane.vaultConfigured = !loadedKey.isEmpty
        } else {
            problem = "Sync did not answer. Try again."
        }
    }

    private func generate() {
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        let token = viewToken
        let boundAccount = account
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        busy = true
        problem = ""
        note = ""
        Task {
            guard viewToken == token, stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let result = await stremio.veraSyncVault("generate", "", boundAccount)
            guard viewToken == token, stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            busy = false
            guard let result else {
                problem = "Sync did not answer. Try again."
                return
            }
            let made = result.string("key")
            key = made
            edited = !made.isEmpty
            reveal = !made.isEmpty
            problem = result.string("error")
        }
    }

    private func save() {
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        let token = viewToken
        let boundAccount = account
        let candidate = trimmedKey
        guard !candidate.isEmpty, stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        busy = true
        problem = ""
        note = ""
        Task {
            guard viewToken == token, stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let result = await stremio.veraSyncVault("save", candidate, boundAccount)
            guard viewToken == token, stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            busy = false
            if result?.bool("saved") == true {
                stremio.profilesLane.vaultConfigured = true
                dismiss()
            } else {
                let err = result?.string("error") ?? ""
                problem = err.isEmpty ? "Sync did not answer. Try again." : err
            }
        }
    }

    private func startOver() {
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        let token = viewToken
        let boundAccount = account
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        busy = true
        problem = ""
        note = ""
        Task {
            guard viewToken == token, stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let result = await stremio.veraSyncVault("startOver", "", boundAccount)
            guard viewToken == token, stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            busy = false
            if result?.bool("saved") == true {
                key = result?.string("key") ?? ""
                edited = !key.isEmpty
                reveal = !key.isEmpty
                stremio.profilesLane.vaultConfigured = true
                note = "New recovery key in use. Save a copy of it, then enter it on your other devices."
            } else {
                let err = result?.string("error") ?? ""
                problem = err.isEmpty ? "Sync did not answer. Try again." : err
            }
        }
    }

    /** Copies the recovery key locally only, expiring after 2 minutes, and tracks ownership so forget() clears it */
    private func copySensitiveKey(_ value: String) {
        UIPasteboard.general.setItems(
            [[UTType.plainText.identifier: value]],
            options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)]
        )
        stremio.profilesLane.recordSensitiveClipboardCopy()
        VeraHaptics.confirm()
        stremio.show("Recovery key copied (clears from clipboard in 2 min)")
    }
}
