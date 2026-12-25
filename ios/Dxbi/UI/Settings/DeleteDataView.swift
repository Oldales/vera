import SwiftUI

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
        VeraList {
            Section {
                if !done.isEmpty {
                    Text(done)
                } else {
                    if !about.isEmpty { Text(about) }
                    if !problem.isEmpty { Text(problem).veraFont(.small).foregroundStyle(Dx.danger) }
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
