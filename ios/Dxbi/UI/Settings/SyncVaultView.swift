import SwiftUI

struct VeraSyncVaultView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @State private var key = ""
    @State private var account = ""
    @State private var problem = ""
    @State private var busy = false
    @State private var confirmStartOver = false

    var body: some View {
        VeraList {
            Section {
                Text("Create a recovery key on your first device, save a safe copy, then enter it on your other devices. Cloudflare never receives this key. Losing every copy means re-entering your API keys.")
                TextField("Recovery key", text: $key)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                if key.isEmpty {
                    Button("Create recovery key") {
                        Task {
                            guard let result = await stremio.veraSyncVault("generate", "", account) else {
                                problem = "Sync did not answer. Try again."
                                return
                            }
                            key = result.string("key")
                            problem = result.string("error")
                        }
                    }
                }
                if !problem.isEmpty { Text(problem).foregroundStyle(Dx.muted) }
                Button(busy ? "Saving…" : "Save") {
                    busy = true
                    Task {
                        let result = await stremio.veraSyncVault("save", key.trimmingCharacters(in: .whitespacesAndNewlines), account)
                        busy = false
                        if result?.bool("saved") == true { dismiss() }
                        else { problem = result?.string("error") ?? "Sync did not answer. Try again." }
                    }
                }
                .disabled(key.isEmpty)
            }
            .disabled(busy)
            Section {
                Button("Lost the key? Start over", role: .destructive) { confirmStartOver = true }
                    .confirmationDialog("Start over with a new recovery key?", isPresented: $confirmStartOver, titleVisibility: .visible) {
                        Button("Start over", role: .destructive) {
                            busy = true
                            problem = ""
                            Task {
                                let result = await stremio.veraSyncVault("startOver", "", account)
                                busy = false
                                if result?.bool("saved") == true {
                                    key = result?.string("key") ?? ""
                                    problem = "New recovery key in use. Save a copy of it, then enter it on your other devices."
                                } else {
                                    problem = result?.string("error") ?? "Sync did not answer. Try again."
                                }
                            }
                        }
                    } message: {
                        Text("The old key stops working on every device. API keys saved on this device are kept; any others have to be typed again.")
                    }
            }
            .disabled(busy)
        }
        .navigationTitle("Encrypted API-key sync")
        .task {
            if let result = await stremio.veraSyncVault("show") {
                key = result.string("key")
                account = result.string("account")
                problem = result.string("error")
            }
        }
    }
}
