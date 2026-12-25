import SwiftUI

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
        VeraList {
            Section {
                if !full.isEmpty { Text(full).veraFont(.small).foregroundStyle(Dx.danger) }
                Text(active.isEmpty ? "Sync is currently off or local-only. Leave blank to use the built-in default, or enter your self-hosted https:// URL." : "Active: \(active)")
                    .veraFont(.small)
                    .foregroundStyle(Dx.muted)
                TextField("https://your-sync.workers.dev/sync", text: $url)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                if !problem.isEmpty { Text(problem).veraFont(.small).foregroundStyle(Dx.danger) }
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
