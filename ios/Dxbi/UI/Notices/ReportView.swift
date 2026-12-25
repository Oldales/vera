import SwiftUI

/** Report a problem: what went wrong, sent with dx.bi's own report (as on the desktop and TV) */
struct ReportView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var sending = false
    @State private var sent: String?
    @State private var preview: JSON?
    @State private var veraDraft = ""
    @State private var problem: String?

    var body: some View {
        VeraList {
            if let sent {
                Section {
                    VStack(alignment: .leading, spacing: VeraSpace.md) {
                        Label("Report sent", systemImage: "checkmark.circle.fill").veraFont(.card).foregroundStyle(Dx.ok)
                        Text("Thanks! Your report code is **\(sent)**. Sent to your configured sync server with the details of what happened.")
                        Button("Copy the Code") { UIPasteboard.general.string = sent }
                    }
                    .padding(.vertical, VeraSpace.xs)
                }
            } else {
                if let preview {
                    VeraSection("Preview report") {
                        let note = preview.string("note")
                        Text("Note to send: " + (note.isEmpty ? "(empty)" : note))
                        Text("Also sent: " + preview.string("context")).foregroundStyle(Dx.secondary)
                    }
                } else {
                    Section {
                        TextField("What went wrong, and what were you doing?", text: $text, axis: .vertical)
                            .lineLimit(5...12)
                            .disabled(sending)
                    } footer: {
                        SectionNote("Don't include passwords or keys. Sent to your configured sync server if remote logging is enabled.")
                    }
                }
                if let problem { Section { Text(problem).foregroundStyle(Dx.danger) } }
                Section {
                    Button {
                        sending = true
                        problem = nil
                        Task {
                            if preview != nil {
                                switch await stremio.report(String(text.prefix(1500)), draftId: preview?.string("draftId") ?? "") {
                                case .success(let code): sent = code
                                case .failure(let failure): problem = failure.message
                                }
                            } else {
                                let got = await stremio.veraReportPreview(String(text.prefix(1500)), draftId: veraDraft)
                                let failed = got?.string("failed") ?? ""
                                if got == nil || !failed.isEmpty { problem = failed.isEmpty ? "Couldn't preview the report." : failed }
                                else { preview = got; veraDraft = got?.string("draftId") ?? "" }
                            }
                            sending = false
                        }
                    } label: {
                        HStack {
                            Text(sending ? "Working…" : preview == nil ? "Preview" : "Send Report")
                            if sending { Spacer(); ProgressView().tint(Dx.muted) }
                        }
                    }
                    .disabled(sending)
                    if preview != nil { Button("Edit Note") { preview = nil }.disabled(sending) }
                }
            }
        }
        .navigationTitle("Report a Problem")
    }
}
