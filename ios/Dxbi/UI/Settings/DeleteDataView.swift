import SwiftUI

/** Delete my data: everything the sync server keeps for this account (wording comes from the shared plugin) */
struct VeraDeleteDataView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss

    @State private var about = ""
    @State private var account = ""
    @State private var problem = ""
    @State private var done = ""
    @State private var loading = true
    @State private var loadFailed = false
    @State private var busy = false
    @State private var confirming = false
    @State private var loadSeq = 0

    private var needsGate: Bool {
        stremio.viewer == nil || (stremio.viewer?.kids == true && !stremio.profilesLane.kidsUnlocked)
    }

    private var sessionKey: String {
        "\(stremio.profilesLane.generation):\(stremio.veraTag(stremio.viewer) ?? "")"
    }

    var body: some View {
        Group {
            if needsGate {
                KidsPinGateView(
                    reason: "Delete my data needs the parental PIN.",
                    onUnlocked: { Task { await load() } },
                    onCancel: { dismiss() }
                )
            } else {
                content
            }
        }
        .navigationTitle(done.isEmpty ? "Delete my data" : "Data deleted")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(busy)
        .task(id: sessionKey) {
            resetForSession()
            guard !needsGate else { return }
            await load()
        }
        .onChange(of: stremio.profilesLane.generation) { _, _ in resetForSession() }
        .onChange(of: stremio.veraTag(stremio.viewer)) { _, _ in resetForSession() }
        .alert("Delete my data?", isPresented: $confirming) {
            Button("Delete", role: .destructive) { deleteNow() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This can't be undone.")
        }
    }

    private var content: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: VeraSpace.lg) {
                if loading && about.isEmpty && problem.isEmpty && done.isEmpty {
                    Loading(text: "Checking account…")
                } else if loadFailed {
                    ReachFailure(title: "Vera isn't ready yet", text: "Nothing was deleted. Try again in a moment.") {
                        Task { await load() }
                    }
                } else if !done.isEmpty {
                    VStack(spacing: VeraSpace.md) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.system(size: 44, weight: .medium))
                            .foregroundStyle(Dx.ok)
                            .accessibilityHidden(true)
                        Text("Data deleted")
                            .veraFont(.editorial)
                            .foregroundStyle(Dx.ivory)
                            .accessibilityAddTraits(.isHeader)
                        Text(done)
                            .veraFont(.body)
                            .foregroundStyle(Dx.secondary)
                            .multilineTextAlignment(.center)
                        VeraButton(label: "Done", kind: .primary, wide: true) { dismiss() }
                            .padding(.top, VeraSpace.sm)
                    }
                    .frame(maxWidth: 420)
                    .frame(maxWidth: .infinity)
                    .padding(.top, VeraSpace.xxl)
                } else {
                    if !about.isEmpty {
                        Text(about)
                            .veraFont(.body)
                            .foregroundStyle(Dx.secondary)
                    }
                    if !problem.isEmpty {
                        Text(problem)
                            .veraFont(.small)
                            .foregroundStyle(Dx.danger)
                    }
                    VeraButton(label: busy ? "Deleting…" : "Delete my data", kind: .destructive, wide: true) {
                        confirming = true
                    }
                    .disabled(busy || loading || account.isEmpty)
                    .padding(.top, VeraSpace.sm)
                }
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.top, VeraSpace.lg)
            .padding(.bottom, VeraSpace.xxxl)
            .frame(maxWidth: 680, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .screenBackground()
    }

    private func resetForSession() {
        confirming = false
        about = ""
        account = ""
        problem = ""
        done = ""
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
        let result = await stremio.veraDeleteData("show")
        guard stremio.sameProfileSession(gen, viewerTag: whoTag), loadSeq == seq else { return }
        loading = false
        loadFailed = result == nil
        about = result?.string("text") ?? ""
        account = result?.string("account") ?? ""
        problem = result?.string("error") ?? ""
    }

    private func deleteNow() {
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        let targetAccount = account
        guard !busy, !targetAccount.isEmpty, stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        busy = true
        problem = ""
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let result = await stremio.veraDeleteData("delete", targetAccount)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            // Cloud sync is now off even when the server answer never arrived: reload settings state
            await stremio.refreshSettings(leaveOut: DxbiSettingsView.leaveOut)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            busy = false
            if result?.bool("deleted") == true {
                let text = result?.string("text") ?? ""
                done = text.isEmpty ? "Your data is deleted from the sync server." : text
            } else {
                let error = result?.string("error") ?? ""
                problem = error.isEmpty ? "Vera didn't hear back. Check Cloud sync, then try again." : error
            }
        }
    }
}
