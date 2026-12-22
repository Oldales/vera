import SwiftUI

/** What to say after too many wrong PINs ([ms]: how long the page said to wait; it says nothing when it doesn't know) */
enum PinWait {
    static func text(_ ms: Double) -> String {
        let seconds = Int((min(max(ms > 0 ? ms : 30_000, 1000), 86_400_000) / 1000).rounded(.up))
        if seconds < 60 { return "Too many tries. Wait \(seconds) s." }
        return "Too many tries. Wait \((seconds + 59) / 60) min."
    }
}

/**
 * Vera: "Who's watching?", as on the computer. It shows once when the app starts with
 * more than one viewer (dx.bi's "Who's watching?" setting), and from Profile. Each viewer has their
 * own Continue Watching, hidden titles, stats, Home rows and watch-party name; a kids profile only
 * shows titles for its age. The rules are the computer's (dx.bi's plugin, phone.vera*): leaving a kids
 * profile needs the parental PIN when one is set, and there can be up to 8 viewers. Renaming, removing,
 * kids settings, avatars and accent colours are in "Manage viewers" on the computer (it syncs to every
 * device).
 */
struct WhoIsWatchingView: View {
    @Environment(Stremio.self) private var stremio
    var onDone: () -> Void

    @State private var list: [JSON] = []
    @State private var current = ""
    @State private var canAdd = true
    @State private var mustChoose = false // (a locked viewer is in use: the picker stays until one is opened)
    // (REV 195: Done shows only once the engine has said the viewer in use isn't locked; with no answer the picker
    // offers Try Again and Sign Out instead, never a way back to a profile that may be locked)
    @State private var loaded = false
    @State private var loadFailed = false
    @State private var askSignOut = false
    @State private var pinStremio = false // (a Stremio profile's own PIN, not the parental one)
    @State private var busy = false
    @State private var problem: String?
    /** What the PIN being asked for is for */
    private enum PinUse: Equatable {
        case open(String)
        case add(String)
    }
    @State private var pinFor: PinUse?
    @State private var pinWhy = ""
    @State private var pin = ""
    @State private var adding = false
    @State private var newName = ""

    var body: some View {
        ZStack {
            Dx.background.ignoresSafeArea()
            ScrollView {
                VStack(spacing: 32) {
                    Text("Who's watching?").font(.largeTitle.bold()).foregroundStyle(.white)
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 112, maximum: 150), spacing: 24)], spacing: 28) {
                        ForEach(list.indices, id: \.self) { i in tile(list[i]) }
                        if mayAdd && stremio.viewer?.kids == false { addTile }
                    }
                    .frame(maxWidth: 640)
                    if let problem {
                        Text(problem).foregroundStyle(Dx.accent).multilineTextAlignment(.center)
                    }
                    Text("Each viewer has their own Continue Watching, hidden titles, stats and Home rows. To rename or remove viewers, make a kids profile, or pick an avatar or accent colour, use Manage viewers on the computer.")
                        .font(.footnote)
                        .foregroundStyle(Dx.muted)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: 480)
                    if loaded && !mustChoose {
                        Button("Done") { done() }.foregroundStyle(Dx.muted).disabled(busy)
                    }
                    if !loaded && !loadFailed { ProgressView() }
                    if loadFailed {
                        Button("Try Again") { Task { await load() } }.foregroundStyle(.white).disabled(busy)
                    }
                    if mustChoose || loadFailed {
                        Button("Sign Out") { askSignOut = true }.foregroundStyle(Dx.muted).disabled(busy)
                    }
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 48)
                .frame(maxWidth: .infinity)
            }
        }
        // (nothing but opening a viewer, Done or Sign Out closes it)
        .interactiveDismissDisabled(mustChoose || !loaded)
        .task { await load() }
        // (opened before the page could answer: the viewers are here now)
        .onChange(of: stremio.viewers.count) { _, count in if !loaded, count > 0 { Task { await load() } } }
        .alert("Sign out?", isPresented: $askSignOut) {
            Button("Sign Out", role: .destructive) {
                stremio.signOut()
                onDone()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("You'll need to sign in to Stremio again. Signing in again opens the main profile.")
        }
        .alert(pinStremio ? "Profile PIN" : "Parental PIN", isPresented: Binding(get: { pinFor != nil }, set: { if !$0 { pinFor = nil } })) {
            SecureField("PIN", text: $pin).keyboardType(.numberPad)
            Button("OK") {
                // (taken out of the field at once: it's asked for again every time)
                let typed = pin
                pin = ""
                switch pinFor {
                case .open(let id)?: choose(id, pin: typed)
                case .add(let name)?: add(name, pin: typed)
                case nil: break
                }
            }
            Button("Cancel", role: .cancel) {
                pin = ""
                pinFor = nil
            }
        } message: {
            Text(pinWhy)
        }
        .alert("Add profile", isPresented: $adding) {
            TextField("Name", text: $newName)
            Button("Add") { add(newName, pin: nil) }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func tile(_ v: JSON) -> some View {
        let id = v.string("id")
        let name = v.string("name")
        let here = id == current
        return Button {
            choose(id, pin: nil)
        } label: {
            VStack(spacing: 8) {
                // their picture, or their first letter (picked in Manage viewers on the computer)
                Text(v.text("image") == nil ? (v.text("icon") ?? String(name.prefix(1)).uppercased()) : String(name.prefix(1)).uppercased())
                    .font(.system(size: v.text("icon") == nil || v.text("image") != nil ? 40 : 52, weight: .black))
                    .foregroundStyle(.white)
                    .frame(width: 96, height: 96)
                    .background(colour(v.text("colour")), in: RoundedRectangle(cornerRadius: 20))
                    // a show character's picture over it (the letter shows while it loads or if it can't)
                    .overlay {
                        if let image = v.text("image"), let url = URL(string: image) {
                            AsyncImage(url: url) { phase in
                                if let picture = phase.image { picture.resizable().scaledToFill() } else { Color.clear }
                            }
                            .frame(width: 96, height: 96, alignment: .top)
                            .clipShape(RoundedRectangle(cornerRadius: 20))
                        }
                    }
                    .padding(5)
                    .overlay(RoundedRectangle(cornerRadius: 24).stroke(here ? Color.white : Color.clear, lineWidth: 3))
                Text(name).lineLimit(1).foregroundStyle(here ? Color.white : Dx.muted)
                if v.bool("kids") {
                    Text("Kids").font(.caption2.weight(.semibold)).foregroundStyle(Dx.accent)
                }
            }
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }

    /** Adding a profile: only once the page has said who's here, and never from a locked or a kids one (a new profile has
        no PIN and no age limit, so it'd be a way around both) */
    private var mayAdd: Bool {
        guard loaded, canAdd, !mustChoose, list.count < 8, let here = list.first(where: { $0.string("id") == current }) else { return false }
        return !here.bool("kids")
    }

    private var addTile: some View {
        Button {
            newName = ""
            adding = true
        } label: {
            VStack(spacing: 8) {
                Image(systemName: "plus")
                    .font(.system(size: 36, weight: .semibold))
                    .foregroundStyle(Dx.muted)
                    .frame(width: 96, height: 96)
                    .overlay(RoundedRectangle(cornerRadius: 20).stroke(Dx.muted, lineWidth: 2))
                    .padding(5)
                Text("Add profile").foregroundStyle(Dx.muted)
            }
        }
        .buttonStyle(.plain)
        .disabled(busy)
    }

    /** A viewer's colour ("#rrggbb"), or the accent */
    private func colour(_ hex: String?) -> Color {
        guard let hex, hex.hasPrefix("#"), hex.count == 7, let n = UInt32(hex.dropFirst(), radix: 16) else { return Dx.accent }
        return Color(red: Double((n >> 16) & 0xFF) / 255, green: Double((n >> 8) & 0xFF) / 255, blue: Double(n & 0xFF) / 255)
    }

    /** Done never leaves a locked viewer in use (the button is hidden then; this is for a tap already on its way) */
    private func done() {
        guard loaded, !mustChoose else { return }
        onDone()
    }

    private func load() async {
        guard let v = await stremio.veraViewers() else {
            if !loaded { loadFailed = true }
            return
        }
        list = v.objects("list")
        current = v.string("current")
        if let w = await stremio.veraWho() {
            canAdd = w.bool("canAdd")
            mustChoose = w.bool("mustChoose")
            loaded = true
            loadFailed = false
        } else if !loaded {
            loadFailed = true
        }
    }

    private func choose(_ id: String, pin: String?) {
        busy = true
        problem = nil
        Task {
            let answer = await stremio.veraChooseViewer(id, pin: pin)
            busy = false
            guard let r = answer else {
                problem = "Couldn't switch right now. Try again in a moment."
                return
            }
            if r.bool("ok") {
                pinFor = nil
                onDone()
            } else if !(await askPin(r, for: .open(id))) {
                problem = r.text("error") ?? "Couldn't switch."
            }
        }
    }

    private func add(_ typedName: String, pin: String?) {
        let name = String(typedName.trimmingCharacters(in: .whitespaces).prefix(20))
        guard !name.isEmpty, !busy, mayAdd, stremio.viewer?.kids == false else { return }
        busy = true
        problem = nil
        Task {
            let r = await stremio.veraAddViewer(name, pin: pin)
            busy = false
            if r?.bool("ok") == true {
                await load()
            } else if let r, await askPin(r, for: .add(name)) {
                return
            } else {
                problem = r?.text("error") ?? "Couldn't add the profile right now. Try again in a moment."
            }
        }
    }

    /**
     * [answer] wants a PIN, or wasn't given the right one: asks for it (again), or after too many tries says how long to
     * wait. false when it's about something else
     */
    private func askPin(_ answer: JSON, for use: PinUse) async -> Bool {
        let wrong = answer.bool("wrongPin")
        guard wrong || answer.bool("needPin") else { return false }
        if answer.bool("locked") {
            pinFor = nil
            problem = PinWait.text(answer.double("retryAfterMs"))
            return true
        }
        let profile = answer.bool("stremioPin")
        // (the alert just closed has to be gone first: one opened while it's closing never shows)
        try? await Task.sleep(for: .milliseconds(600))
        guard !busy, pinFor == nil, !adding, !askSignOut else { return true }
        pin = ""
        pinStremio = profile
        pinWhy = wrong ? (profile ? "That isn't the profile's PIN. Try again." : "That isn't the parental PIN. Try again.") : answer.string("why")
        pinFor = use
        return true
    }
}
