import SwiftUI

/**
 * Watch party, as a sheet (Android's PartySheet): start one or join with a code, then the code to send friends, what's on,
 * who's watching and a chat. When the host plays something, everyone's player opens it in sync, each from their own addons.
 */
struct PartyView: View {
    @Environment(Stremio.self) private var stremio
    /** The party as the page tells of it (`phone.party.state`); nil until it has */
    @State private var state: JSON?
    /** Times in a row the page didn't say */
    @State private var misses = 0
    @State private var asked = 0
    @State private var tall: CGFloat = 420

    var body: some View {
        // (as tall as what's on it; taller by hand, or for the keyboard)
        VeraSheet(title: "Watch party", meta: "Watch in sync with friends", detents: [.height(tall + VeraSize.bar + VeraSpace.xl), .large]) {
            ScrollViewReader { scroll in
                ScrollView {
                    Group {
                        if let state {
                            if state.bool("active") { PartyRoom(state: state, refresh: refresh) } else {
                                PartyLobby(state: state, refresh: refresh) { scroll.scrollTo(PartyLobby.problemPlace) }
                            }
                        } else if misses > 1 {
                            ReachFailure(title: "Watch party didn't load", text: "Check your connection and try again.") {
                                misses = 0
                                asked += 1
                            }
                        } else {
                            Loading()
                        }
                    }
                    .frame(maxWidth: 640)
                    .frame(maxWidth: .infinity)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { tall = $0 }
                }
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.interactively)
            .task(id: asked) {
                // kept current while it's open: people join, the host plays, chat arrives
                while !Task.isCancelled {
                    _ = await refresh()
                    try? await Task.sleep(for: .seconds(1.5))
                }
            }
        }
    }

    private func refresh() async -> JSON? {
        let now = await stremio.party()
        if let now {
            state = now
            misses = 0
        } else if !Task.isCancelled {
            misses += 1
        }
        return now
    }
}

// MARK: - Before a party

private struct PartyLobby: View {
    enum Going { case starting, joining, rejoining }
    private enum Field { case name, code }
    static let problemPlace = "party-problem"

    @Environment(Stremio.self) private var stremio
    @Environment(\.dynamicTypeSize) private var textSize
    var state: JSON
    /** Asks the page again; what it says now */
    var refresh: () async -> JSON?
    /** Scrolls to the problem: with large text it's below the sheet's edge */
    var showProblem: () -> Void
    @FocusState private var typing: Field?
    @State private var name: String
    @State private var code = ""
    @State private var going: Going?
    @State private var problem: String?

    init(state: JSON, refresh: @escaping () async -> JSON?, showProblem: @escaping () -> Void) {
        self.state = state
        self.refresh = refresh
        self.showProblem = showProblem
        // (the name they had last time)
        _name = State(initialValue: state.string("name"))
    }

    private var cleanName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var cleanCode: String { code.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var named: Bool { !cleanName.isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: VeraSpace.lg) {
            LumiMark(symbol: "person.2.fill").frame(maxWidth: .infinity)
            VStack(alignment: .leading, spacing: VeraSpace.sm) {
                SectionTitle("Your name").accessibilityHidden(true)
                TextField("Your name", text: $name, prompt: Text("What should friends see?").foregroundStyle(Dx.quiet))
                    .textInputAutocapitalization(.words)
                    .autocorrectionDisabled()
                    .submitLabel(.done)
                    .focused($typing, equals: .name)
                    // (the largest text is as tall as the field)
                    .padding(.vertical, VeraSpace.sm)
                    .veraField()
                    .accessibilityLabel("Your name")
                    .onChange(of: name) { _, now in if now.count > 24 { name = String(now.prefix(24)) } }
            }
            VeraButton(label: going == .starting ? "Starting…" : "Start a party", kind: .primary, wide: true) {
                go(.starting) { await stremio.startParty(name: cleanName) }
            }
            .disabled(!named)
            Text("or join one").veraFont(.meta).foregroundStyle(Dx.muted).frame(maxWidth: .infinity)
            let row = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: VeraSpace.md)) : AnyLayout(HStackLayout(spacing: VeraSpace.md))
            row {
                TextField("Party code", text: $code, prompt: Text("Party code").foregroundStyle(Dx.quiet))
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled()
                    .submitLabel(.join)
                    .focused($typing, equals: .code)
                    .padding(.vertical, VeraSpace.sm)
                    .veraField()
                    .accessibilityLabel("Party code")
                    .onChange(of: code) { _, now in if now.count > 14 { code = String(now.prefix(14)) } }
                    .onSubmit(join)
                VeraButton(label: going == .joining ? "Joining…" : "Join", wide: textSize.isAccessibilitySize, action: join).disabled(!named || cleanCode.isEmpty)
            }
            if let last = state.text("lastCode") {
                // (at the largest text sizes all of it on one line would be small print)
                VeraButton(label: going == .rejoining ? "Joining…" : textSize.isAccessibilitySize ? "Rejoin \(last)" : "Rejoin last party · \(last)", wide: true) {
                    go(.rejoining) { await stremio.joinParty(code: last, name: cleanName) }
                }
                .accessibilityLabel(going == .rejoining ? Text("Joining…") : Text("Rejoin last party, \(Text(last).speechSpellsOutCharacters())"))
                .disabled(!named)
            }
            if !named { Text("Pick a name first, so friends know who joined.").veraFont(.small).foregroundStyle(Dx.secondary) }
            if let problem { Text(problem).veraFont(.small).foregroundStyle(Dx.danger).id(Self.problemPlace) }
            HStack(alignment: .firstTextBaseline, spacing: VeraSpace.sm) {
                Image(systemName: "lock").accessibilityHidden(true)
                Text("End-to-end encrypted with the party code. Everyone streams from their own addons and debrid account: links and keys are never shared.")
            }
            .veraFont(.meta)
            .foregroundStyle(Dx.muted)
        }
        .disabled(going != nil)
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.md)
        .padding(.bottom, VeraSpace.lg)
    }

    private func join() {
        guard named, !cleanCode.isEmpty else { return }
        go(.joining) { await stremio.joinParty(code: cleanCode, name: cleanName) }
    }

    /** A problem is said here, with the keyboard gone: it would be over it */
    private func go(_ way: Going, _ work: @escaping () async -> String?) {
        guard going == nil else { return }
        going = way
        problem = nil
        typing = nil
        Task {
            var why = await work()
            let now = await refresh()
            if why == nil, now?.bool("active") != true { why = way == .starting ? "The party didn't start. Try again." : "Couldn't join the party. Try again." }
            problem = why
            going = nil
            if let why {
                UIAccessibility.post(notification: .announcement, argument: why)
                // (once it's drawn, and the sheet has grown with it)
                try? await Task.sleep(for: .seconds(VeraMotion.ui))
                showProblem()
            }
        }
    }
}

// MARK: - In a party

private struct PartyRoom: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dynamicTypeSize) private var textSize
    var state: JSON
    /** Asks the page again; what it says now */
    var refresh: () async -> JSON?
    @State private var words = ""
    @State private var leaving = false
    @State private var chatHeight: CGFloat = 0
    @FocusState private var typing: Bool
    /** The chat's own room on the sheet: past it, it scrolls */
    @ScaledMetric(relativeTo: .body) private var chatRoom: CGFloat = 180

    private var code: String { state.string("code") }
    private var host: Bool { state.bool("isHost") }
    private var members: [JSON] { state.objects("members") }
    private var chat: [JSON] { state.objects("chat") }

    private var status: String {
        if state.bool("connecting") { return "Connecting…" }
        return state.bool("connected") ? "Connected · \(members.count) watching" : "Reconnecting…"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: VeraSpace.xl) {
            VStack(alignment: .leading, spacing: VeraSpace.sm) {
                Text(status).veraFont(.label).foregroundStyle(state.bool("connected") && !state.bool("connecting") ? Dx.ok : Dx.muted)
                SectionTitle("Party code · send it to friends").accessibilityHidden(true)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: VeraSpace.sm) {
                        codeText
                        Spacer(minLength: VeraSpace.sm)
                        codeButtons(wide: false)
                    }
                    VStack(alignment: .leading, spacing: VeraSpace.md) {
                        codeText.minimumScaleFactor(0.5)
                        HStack(spacing: VeraSpace.sm) { codeButtons(wide: true) }
                    }
                }
            }
            if let media = state.object("media") { watching(media) } else {
                Text(host ? "Play anything: everyone in the party opens it with you." : "Waiting for the host to play something…").foregroundStyle(Dx.secondary)
            }
            VStack(alignment: .leading, spacing: VeraSpace.md) {
                SectionTitle("People").accessibilityAddTraits(.isHeader)
                ForEach(Array(members.enumerated()), id: \.offset) { _, member in person(member) }
            }
            VStack(alignment: .leading, spacing: VeraSpace.sm) {
                SectionTitle("Chat").accessibilityAddTraits(.isHeader)
                if chat.isEmpty { Text("No messages yet.").veraFont(.small).foregroundStyle(Dx.muted) } else { messages }
                HStack(spacing: VeraSpace.sm) {
                    TextField("Say something", text: $words, prompt: Text("Say something…").foregroundStyle(Dx.quiet))
                        .focused($typing)
                        .submitLabel(.send)
                        .padding(.vertical, VeraSpace.sm)
                        .veraField()
                        .accessibilityLabel("Say something")
                        .onChange(of: words) { _, now in if now.count > 300 { words = String(now.prefix(300)) } }
                        .onSubmit {
                            say()
                            typing = true
                        }
                    CircleButton(icon: "paperplane.fill", label: "Send", action: say)
                        .disabled(clean.isEmpty)
                        .opacity(clean.isEmpty ? 0.45 : 1)
                }
            }
            VeraButton(label: "Leave party", wide: true) {
                leaving = true
                Task {
                    await stremio.leaveParty()
                    _ = await refresh()
                    leaving = false
                }
            }
            .disabled(leaving)
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.md)
        .padding(.bottom, VeraSpace.lg)
    }

    private var codeText: some View {
        Text(code)
            .tracking(2)
            .veraFont(.screen)
            .monospacedDigit()
            .foregroundStyle(Dx.text)
            .lineLimit(1)
            .textSelection(.enabled)
            // (read out letter by letter: it's to be told to someone)
            .accessibilityLabel(Text("Party code, \(Text(code).speechSpellsOutCharacters())"))
    }

    @ViewBuilder
    private func codeButtons(wide: Bool) -> some View {
        VeraButton(label: "Copy", wide: wide) {
            UIPasteboard.general.string = code
            stremio.show("Code copied")
        }
        .accessibilityLabel("Copy the party code")
        ShareLink(item: "Join my Vera watch party: \(code)") { Text("Share") }
            .buttonStyle(VeraButtonStyle(wide: wide))
            .accessibilityLabel("Share the party code")
    }

    /** What's on, and the way (back) into it when it isn't open here */
    private func watching(_ media: JSON) -> some View {
        let row = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.md)) : AnyLayout(HStackLayout(spacing: VeraSpace.md))
        return row {
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                SectionTitle("Now watching")
                Text(media.string("title")).veraFont(.card).foregroundStyle(Dx.text).lineLimit(textSize.isAccessibilitySize ? nil : 1)
                Text(media.bool("playing") ? "Playing" : "Paused").veraFont(.meta).foregroundStyle(Dx.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if !media.bool("here") {
                VeraButton(label: host ? "Resume" : "Join", kind: .primary, wide: textSize.isAccessibilitySize) { stremio.rejoinParty() }
            }
        }
        .padding(VeraSpace.md)
        .background(Dx.raised, in: .rect(cornerRadius: VeraRadius.control))
    }

    private func person(_ member: JSON) -> some View {
        HStack(spacing: VeraSpace.md) {
            ViewerFace(viewer: Viewer(["name": member.string("name"), "colour": "#1B1B20"]), size: 34)
            VStack(alignment: .leading, spacing: 0) {
                Text(member.string("name") + (member.bool("self") ? " (you)" : "") + (member.bool("host") ? " · host" : "")).veraFont(.card).foregroundStyle(Dx.text)
                Text(member.string("line")).veraFont(.meta).foregroundStyle(Dx.muted)
            }
        }
        .accessibilityElement(children: .combine)
    }

    /** The newest at the foot, where it opens */
    private var messages: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: VeraSpace.xs) {
                ForEach(Array(chat.enumerated()), id: \.offset) { _, message in
                    Text("\(message.string("name")): \(message.string("text"))")
                        .veraFont(.small)
                        .foregroundStyle(message.bool("mine") ? Dx.text : Dx.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { chatHeight = $0 }
        }
        .defaultScrollAnchor(.bottom)
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: min(max(chatHeight, 1), chatRoom))
    }

    private var clean: String { words.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func say() {
        let text = clean
        guard !text.isEmpty else { return }
        words = ""
        Task {
            await stremio.sayInParty(text)
            _ = await refresh()
        }
    }
}
