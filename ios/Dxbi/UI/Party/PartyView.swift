import SwiftUI

/** dx.bi's watch party: start one or join with a code; everyone streams from their own addons */
struct PartyView: View {
    @Environment(Stremio.self) private var stremio
    @AppStorage("partyName") private var name = ""
    @State private var code = ""
    @State private var state: JSON?
    @State private var busy = false
    @State private var message = ""

    private var active: Bool { state?.bool("active") == true }

    var body: some View {
        VeraSheet(title: "Watch Party") {
            VeraList {
                if active, let state { lobby(state) } else { start }
            }
            .task {
                // kept current while it's open: who's here, what's playing, the chat
                while !Task.isCancelled {
                    state = await stremio.party()
                    try? await Task.sleep(for: .seconds(2))
                }
            }
        }
    }

    @ViewBuilder
    private var start: some View {
        Section {
            TextField("Your name", text: $name)
        } footer: {
            SectionNote("Watch together, in sync, with friends anywhere. End-to-end encrypted.")
        }
        VeraSection("Start a party") {
            Button { go { await stremio.startParty(name: name) } } label: { Label("Start a Party", systemImage: "person.2.fill") }
                .disabled(name.isEmpty || busy)
        }
        VeraSection("Join a party") {
            TextField("Party code", text: $code)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
            Button { go { await stremio.joinParty(code: code, name: name) } } label: { Label("Join", systemImage: "arrow.right.circle.fill") }
                .disabled(name.isEmpty || code.isEmpty || busy)
        }
    }

    @ViewBuilder
    private func lobby(_ s: JSON) -> some View {
        Section {
            VStack(spacing: VeraSpace.sm) {
                Text(s.string("code")).veraFont(.screen).textSelection(.enabled)
                Text(s.bool("connected") ? "Connected" : "Connecting…").veraFont(.meta).foregroundStyle(Dx.muted)
                if let code = s.text("code") { ShareLink(item: "Join my Vera watch party: \(code)") { Label("Invite", systemImage: "square.and.arrow.up") }.padding(.top, VeraSpace.xs) }
            }
            .frame(maxWidth: .infinity)
        }
        if let media = s.object("media") {
            VeraSection("Playing") { Label(media.string("title"), systemImage: media.bool("playing") ? "play.fill" : "pause.fill") }
        }
        VeraSection("People") {
            ForEach(Array(s.objects("members").enumerated()), id: \.offset) { _, m in
                VStack(alignment: .leading) {
                    Text(m.string("name") + (m.bool("self") ? " (you)" : "") + (m.bool("host") ? " · Host" : "")).veraFont(.card)
                    Text(m.string("line")).veraFont(.meta).foregroundStyle(Dx.muted)
                }
            }
        }
        VeraSection("Chat") {
            ForEach(Array(s.objects("chat").enumerated()), id: \.offset) { _, m in
                Text("\(Text(m.string("name") + ":").font(VeraType.control.font)) \(m.string("text"))")
            }
            HStack {
                TextField("Say something", text: $message).onSubmit(say)
                Button("Send", action: say).disabled(message.isEmpty)
            }
        }
        Section {
            Button("Leave Party", role: .destructive) { stremio.leaveParty() }
        }
    }

    private func say() {
        guard !message.isEmpty else { return }
        stremio.sayInParty(message)
        message = ""
    }

    private func go(_ work: @escaping () async -> String?) {
        busy = true
        Task {
            if let problem = await work() { stremio.show(problem) }
            state = await stremio.party()
            busy = false
        }
    }
}
