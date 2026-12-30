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
 * Vera: "Who's watching?", matching Android's `VeraWho.kt`.
 * Shows at launch when configured or when the active profile is locked (`mustChoose`), and from Profile.
 * Supports switching profiles, Edit mode / hold-to-edit (`EditProfileView`), adding profiles, parental &
 * Stremio profile PIN prompts with lockout handling, and fail-closed Try Again / Sign Out recovery.
 */
struct WhoIsWatchingView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /** Opened from `LaunchCover` after 15 s with no page answer: offer Try Again / Sign Out promptly. */
    var stuckAtStart: Bool = false
    var onDone: () -> Void

    @State private var data: ProfilesData?
    @State private var list: [ProfileItem] = []
    @State private var current = ""
    @State private var canAdd = true
    @State private var mustChoose = false // (a locked viewer is in use: the picker stays until one is opened)
    // (REV 195: Done shows only once the engine has said the viewer in use isn't locked; with no answer the picker
    // offers Try Again and Sign Out instead, never a way back to a profile that may be locked)
    @State private var loaded = false
    @State private var loadFailed = false
    @State private var askSignOut = false
    @State private var editing = false
    @State private var editPin: String?
    @State private var editTarget: ProfileItem?
    @State private var pinStremio = false // (a Stremio profile's own PIN, not the parental one)
    @State private var busy = false
    @State private var choosing = false
    @State private var pickingId: String?
    @State private var problem: String?
    @State private var loadSeq = 0
    @State private var pinPromptNonce = 0

    /** What the PIN being asked for is for */
    private enum PinUse: Equatable {
        case open(ProfileItem)
        case edit(ProfileItem)
        case addPrompt
        case add(String)
    }
    @State private var pinFor: PinUse?
    @State private var pinWhy = ""
    @State private var pin = ""
    @State private var adding = false
    @State private var newName = ""

    private var currentProfile: ProfileItem? {
        list.first { $0.id == current }
    }

    private var isKids: Bool {
        currentProfile?.isKids == true || stremio.viewer?.kids == true
    }

    private var canEdit: Bool {
        loaded && ProfilePolicy.canEditProfiles(mustChoose: mustChoose) && data?.full == true
    }

    /** Adding a profile: only once the page has said who's here, and never from a locked or a kids one (a new profile has
        no PIN and no age limit, so it'd be a way around both) */
    private var mayAdd: Bool {
        guard loaded, !mustChoose, list.count < 8 else { return false }
        let canManage = data?.canManage ?? true
        return ProfilePolicy.canShowAddProfile(
            mustChoose: mustChoose,
            isKids: isKids,
            canAdd: canAdd,
            canManage: canManage,
            pinVerified: editPin != nil
        )
    }

    var body: some View {
        ZStack {
            Dx.ground.ignoresSafeArea()
            ScrollView {
                VStack(spacing: VeraSpace.xxl) {
                    topBar

                    Text(editing ? "Edit profiles" : "Who's watching?")
                        .veraFont(.screen)
                        .foregroundStyle(Dx.ivory)
                        .multilineTextAlignment(.center)
                        .padding(.top, VeraSpace.lg)
                        .accessibilityAddTraits(.isHeader)

                    LazyVGrid(
                        columns: [
                            GridItem(.fixed(128), spacing: VeraSpace.xxl, alignment: .top),
                            GridItem(.fixed(128), spacing: VeraSpace.xxl, alignment: .top),
                        ],
                        spacing: VeraSpace.section
                    ) {
                        ForEach(list) { profile in
                            tile(profile)
                        }
                        if mayAdd && stremio.viewer?.kids == false { addTile }
                    }
                    .frame(maxWidth: 420)
                    .padding(.top, VeraSpace.sm)

                    if let problem {
                        Text(problem)
                            .veraFont(.small)
                            .foregroundStyle(Dx.danger)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: 420)
                    }

                    footerHint

                    VStack(spacing: VeraSpace.md) {
                        if loaded && !mustChoose {
                            Button("Done") { done() }
                                .buttonStyle(VeraButtonStyle())
                                .disabled(busy)
                        }
                        if !loaded && !loadFailed {
                            ProgressView().tint(Dx.muted)
                        }
                        if loadFailed {
                            Button("Try Again") { Task { await load(fromRetry: true) } }
                                .buttonStyle(VeraButtonStyle(kind: .primary))
                                .disabled(busy)
                        }
                        if mustChoose || loadFailed {
                            Button("Sign Out") { askSignOut = true }
                                .buttonStyle(VeraButtonStyle())
                                .disabled(busy)
                        }
                    }
                    .padding(.top, VeraSpace.xs)
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.vertical, VeraSpace.lg)
                .frame(maxWidth: .infinity)
            }
        }
        // (nothing but opening a viewer, Done or Sign Out closes it)
        .interactiveDismissDisabled(mustChoose || !loaded)
        .task { await load() }
        // (opened before the page could answer: the viewers are here now)
        .onChange(of: stremio.viewers.count) { _, count in
            if !loaded, count > 0 { Task { await load() } }
        }
        .onChange(of: stremio.veraSignOutSeq) { _, _ in
            resetTransientState()
            loaded = false
            mustChoose = true
            data = nil
        }
        .onChange(of: stremio.profilesLane.generation) { _, _ in
            resetTransientState()
            // Always invalidate the previous viewer's snapshot (even while busy) so Done cannot reopen a locked viewer
            loaded = false
            mustChoose = true
            data = nil
            if !choosing {
                Task { await load() }
            }
        }
        .onChange(of: canEdit) { _, allowed in
            if !allowed {
                editing = false
                editTarget = nil
                adding = false
                if case .edit = pinFor { pinFor = nil }
                if case .addPrompt = pinFor { pinFor = nil }
                if case .add = pinFor { pinFor = nil }
            }
        }
        .onDisappear { resetTransientState() }
        .fullScreenCover(item: $editTarget) { target in
            NavigationStack {
                EditProfileView(
                    id: target.id,
                    initialProfiles: data,
                    initialPin: editPin,
                    onPin: { editPin = $0 },
                    onFinished: { changed in
                        editTarget = nil
                        if changed {
                            // Fail-closed until fresh profile data confirms whether the replacement viewer is locked
                            loaded = false
                            mustChoose = true
                            editing = false
                            data = nil
                            Task { await load() }
                        }
                    },
                    fromWhoIsWatching: true
                )
            }
            .environment(stremio)
        }
        .alert("Sign out?", isPresented: $askSignOut) {
            Button("Sign Out", role: .destructive) {
                resetTransientState()
                stremio.signOut()
                onDone()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("You'll need to sign in to Stremio again. Signing in again opens the main profile.")
        }
        .alert(
            pinAlertTitle,
            isPresented: Binding(get: { pinFor != nil }, set: { if !$0 { pin = ""; pinFor = nil } })
        ) {
            SecureField("PIN", text: $pin).keyboardType(.numberPad)
            Button("OK") {
                // (taken out of the field at once: it's asked for again every time)
                let typed = ProfilePolicy.sanitizedPin(pin, maxDigits: pinStremio ? 4 : 8)
                pin = ""
                let target = pinFor
                pinFor = nil
                switch target {
                case .open(let p)?: choose(p, pin: typed)
                case .edit(let p)?: verifyPinForEdit(p, pin: typed)
                case .addPrompt?: verifyPinForAdd(pin: typed)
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
            Button("Add") { add(newName, pin: editPin) }
            Button("Cancel", role: .cancel) { newName = "" }
        }
    }

    private var pinAlertTitle: String {
        if case .open(let p) = pinFor, pinStremio {
            return "\(p.name)'s PIN"
        }
        return pinStremio ? "Profile PIN" : "Parental PIN"
    }

    private var topBar: some View {
        HStack {
            Wordmark(size: 32)
            Spacer()
            if canEdit {
                Button {
                    VeraHaptics.tick()
                    withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui))) {
                        editing.toggle()
                    }
                } label: {
                    HStack(spacing: VeraSpace.xs + VeraSpace.hair) {
                        if !editing {
                            Image(systemName: "pencil")
                                .font(.system(size: 14, weight: .semibold))
                                .accessibilityHidden(true)
                        }
                        Text(editing ? "Done" : "Edit")
                            .veraFont(.label)
                    }
                    .foregroundStyle(Dx.text)
                    .padding(.horizontal, VeraSpace.lg)
                    .frame(minHeight: VeraSize.touch)
                    .background(Dx.raised, in: .capsule)
                    .overlay(Capsule().strokeBorder(Dx.border))
                    .contentShape(.capsule)
                }
                .buttonStyle(VeraPressStyle())
                .disabled(busy)
                .accessibilityLabel(editing ? "Finish editing profiles" : "Edit profiles")
            }
        }
        .frame(maxWidth: 680)
    }

    @ViewBuilder
    private var footerHint: some View {
        if busy {
            ProgressView().tint(Dx.accent)
        } else if loaded {
            Text(
                mustChoose
                    ? "Choose a profile to continue."
                    : editing
                        ? "Tap a profile to change its name, picture and settings."
                        : canEdit
                            ? "Press and hold a profile to edit it"
                            : "Each viewer has their own Continue Watching, hidden titles, stats and Home rows."
            )
            .veraFont(.small)
            .foregroundStyle(Dx.muted)
            .multilineTextAlignment(.center)
            .frame(maxWidth: 420)
        }
    }

    private func tile(_ p: ProfileItem) -> some View {
        let here = p.id == current
        let picked = pickingId == p.id
        let dimmed = pickingId != nil && !picked
        let radius: CGFloat = 112 / 5
        let showRing = picked || (here && !editing)

        return Button {
            VeraHaptics.tick()
            if editing && canEdit {
                startEdit(p)
            } else {
                choose(p, pin: nil)
            }
        } label: {
            VStack(spacing: VeraSpace.sm) {
                ZStack {
                    ProfileAvatarView(
                        name: p.name,
                        colour: p.colour,
                        icon: p.icon,
                        image: p.image,
                        size: 112,
                        radius: radius
                    )
                    if p.isKids {
                        VStack {
                            Spacer()
                            HStack {
                                Text(p.kidsBadgeText)
                                    .veraFont(.micro)
                                    .lineLimit(1)
                                    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                                    .foregroundStyle(Dx.ink)
                                    .padding(.horizontal, VeraSpace.sm)
                                    .padding(.vertical, VeraSpace.hair)
                                    .background(Dx.warn, in: .rect(cornerRadius: VeraRadius.small))
                                    .padding(VeraSpace.sm)
                                Spacer()
                            }
                        }
                        .frame(width: 112, height: 112)
                    }
                    if editing && canEdit {
                        RoundedRectangle(cornerRadius: radius)
                            .fill(Dx.ground.opacity(0.55))
                            .frame(width: 112, height: 112)
                            .overlay {
                                Image(systemName: "pencil")
                                    .font(.system(size: 28, weight: .semibold))
                                    .foregroundStyle(Dx.ivory)
                                    .accessibilityHidden(true)
                            }
                    }
                }
                .padding(VeraSpace.xs)
                .overlay(
                    RoundedRectangle(cornerRadius: radius + VeraSpace.xs)
                        .strokeBorder(showRing ? Dx.ivory : .clear, lineWidth: 2.5)
                )

                Text(p.name)
                    .veraFont(.control)
                    .lineLimit(1)
                    .minimumScaleFactor(textSize.isAccessibilitySize ? 0.4 : 1)
                    .foregroundStyle(here ? Dx.ivory : Dx.text)

                if p.admin {
                    Text("Admin")
                        .veraFont(.meta)
                        .lineLimit(1)
                        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                        .foregroundStyle(Dx.muted)
                        .padding(.horizontal, VeraSpace.sm)
                        .padding(.vertical, VeraSpace.hair)
                        .background(Dx.placeholder, in: .rect(cornerRadius: VeraRadius.small))
                } else if p.stremioPin || p.pinToOpen {
                    Image(systemName: "lock.fill")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Dx.muted)
                        .accessibilityLabel("Has a PIN")
                }
            }
            .frame(width: 128)
            .scaleEffect(picked && !reduceMotion ? 1.05 : 1)
            .opacity(dimmed ? 0.35 : 1)
            .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: pickingId)
        }
        .buttonStyle(VeraPressStyle())
        .disabled(busy)
        .contextMenu {
            if canEdit && !busy {
                Button {
                    startEdit(p)
                } label: {
                    Label("Edit profile", systemImage: "pencil")
                }
            }
        }
        .accessibilityLabel(tileAccessibilityLabel(p, here: here))
        .accessibilityAction(named: "Edit \(p.name)") {
            if canEdit && !busy { startEdit(p) }
        }
    }

    private func tileAccessibilityLabel(_ p: ProfileItem, here: Bool) -> String {
        var parts = [p.name]
        if p.isKids { parts.append(p.kidsBadgeText) }
        if p.admin { parts.append("Admin") }
        if p.stremioPin || p.pinToOpen { parts.append("Locked with PIN") }
        if here { parts.append("Current profile") }
        if editing && canEdit { parts.append("Double tap to edit") }
        return parts.joined(separator: ", ")
    }

    private var addTile: some View {
        let radius: CGFloat = 112 / 5
        return Button {
            VeraHaptics.tick()
            if data?.editNeedsPin == true && editPin == nil {
                pin = ""
                pinStremio = false
                pinWhy = "Adding a profile needs the parental PIN."
                pinFor = .addPrompt
            } else {
                newName = ""
                adding = true
            }
        } label: {
            VStack(spacing: VeraSpace.sm) {
                RoundedRectangle(cornerRadius: radius)
                    .stroke(Dx.borderStrong, style: StrokeStyle(lineWidth: 2, dash: [7, 5]))
                    .frame(width: 112, height: 112)
                    .background(Dx.surface, in: .rect(cornerRadius: radius))
                    .overlay {
                        Image(systemName: "plus")
                            .font(.system(size: 36, weight: .regular))
                            .foregroundStyle(Dx.secondary)
                            .accessibilityHidden(true)
                    }
                    .padding(VeraSpace.xs)
                Text("Add profile")
                    .veraFont(.control)
                    .foregroundStyle(Dx.muted)
            }
            .frame(width: 128)
            .opacity(pickingId != nil ? 0.3 : 1)
        }
        .buttonStyle(VeraPressStyle())
        .disabled(busy)
    }

    /** Done never leaves a locked viewer in use (the button is hidden then; this is for a tap already on its way) */
    private func done() {
        guard loaded, !mustChoose, !busy else { return }
        onDone()
    }

    private func load(fromRetry: Bool = false) async {
        loadSeq += 1
        let seq = loadSeq
        let signOutSeq = stremio.veraSignOutSeq
        let gen = stremio.profilesLane.generation
        if fromRetry { loadFailed = false }

        // Offer Try Again and Sign Out promptly when the engine never answers, instead of waiting 50–70 s
        // for sequential veraProfiles/veraViewers/veraWho timeouts. A later answer on this loadSeq still wins.
        let immediateRecovery = !fromRetry && stuckAtStart && !stremio.ready && stremio.viewers.isEmpty
        if immediateRecovery && !loaded { loadFailed = true }
        let recoveryTimer = Task { @MainActor in
            guard !immediateRecovery else { return }
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled, seq == loadSeq, signOutSeq == stremio.veraSignOutSeq,
                  gen == stremio.profilesLane.generation, !loaded else { return }
            loadFailed = true
        }
        defer { recoveryTimer.cancel() }

        if let rawProfiles = await stremio.veraProfiles() {
            guard seq == loadSeq, signOutSeq == stremio.veraSignOutSeq, gen == stremio.profilesLane.generation else { return }
            let parsed = ProfilesData(rawProfiles)
            data = parsed
            list = parsed.list
            current = parsed.current
            canAdd = parsed.canAdd
            mustChoose = parsed.mustChoose
            loaded = true
            loadFailed = false
            return
        }

        guard let v = await stremio.veraViewers() else {
            guard seq == loadSeq, signOutSeq == stremio.veraSignOutSeq, gen == stremio.profilesLane.generation else { return }
            if !loaded { loadFailed = true }
            return
        }
        guard seq == loadSeq, signOutSeq == stremio.veraSignOutSeq, gen == stremio.profilesLane.generation else { return }
        if let w = await stremio.veraWho() {
            guard seq == loadSeq, signOutSeq == stremio.veraSignOutSeq, gen == stremio.profilesLane.generation else { return }
            let fallback = ProfilesData.fromFallback(viewers: v, who: w)
            data = fallback
            list = fallback.list
            current = fallback.current
            canAdd = fallback.canAdd
            mustChoose = fallback.mustChoose
            loaded = true
            loadFailed = false
        } else if !loaded {
            loadFailed = true
        }
    }

    private func startEdit(_ p: ProfileItem) {
        guard ProfilePolicy.canEditProfiles(mustChoose: mustChoose), let d = data else {
            problem = "Choose a profile first to edit profiles."
            return
        }
        problem = nil
        if !d.canManage {
            if p.id == d.current {
                editTarget = p
            } else {
                problem = "Only the main profile can change other profiles, as in Stremio. Press and hold your own to change its picture and colour."
            }
            return
        }
        if d.editNeedsPin && editPin == nil {
            pin = ""
            pinStremio = false
            pinWhy = "Editing profiles needs the parental PIN."
            pinFor = .edit(p)
        } else {
            editTarget = p
        }
    }

    private func verifyPinForEdit(_ p: ProfileItem, pin entered: String) {
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        let signOutSeq = stremio.veraSignOutSeq
        busy = true
        problem = nil
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag), signOutSeq == stremio.veraSignOutSeq else {
                busy = false
                return
            }
            let r = await stremio.veraPinCheck(entered)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag), signOutSeq == stremio.veraSignOutSeq else {
                busy = false
                return
            }
            busy = false
            if r?.bool("ok") == true {
                guard !mustChoose, ProfilePolicy.canEditProfiles(mustChoose: mustChoose) else { return }
                editPin = entered
                editTarget = p
            } else {
                problem = ProfilePolicy.pinProblem(from: r)
            }
        }
    }

    private func verifyPinForAdd(pin entered: String) {
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        let signOutSeq = stremio.veraSignOutSeq
        busy = true
        problem = nil
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag), signOutSeq == stremio.veraSignOutSeq else {
                busy = false
                return
            }
            let r = await stremio.veraPinCheck(entered)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag), signOutSeq == stremio.veraSignOutSeq else {
                busy = false
                return
            }
            busy = false
            if r?.bool("ok") == true {
                guard !mustChoose, canAdd, stremio.viewer?.kids == false else { return }
                editPin = entered
                newName = ""
                adding = true
            } else {
                problem = ProfilePolicy.pinProblem(from: r)
            }
        }
    }

    private func choose(_ p: ProfileItem, pin enteredPin: String?) {
        guard !busy else { return }
        let signOutSeq = stremio.veraSignOutSeq
        choosing = true
        busy = true
        pickingId = p.id
        problem = nil
        Task {
            let answer = await stremio.veraChooseViewer(p.id, pin: enteredPin)
            choosing = false
            guard signOutSeq == stremio.veraSignOutSeq else {
                busy = false
                pickingId = nil
                return
            }
            busy = false
            guard let r = answer else {
                pickingId = nil
                if !loaded { Task { await load() } }
                problem = "Couldn't switch right now. Try again in a moment."
                return
            }
            let pinBlocked = r.bool("needPin") || r.bool("wrongPin") || r.bool("locked")
            if r.bool("ok") && !pinBlocked {
                pinFor = nil
                onDone()
            } else {
                pickingId = nil
                if !loaded { Task { await load() } }
                if !(await askPin(r, for: .open(p))) {
                    problem = r.text("error") ?? "Couldn't switch."
                }
            }
        }
    }

    private func add(_ typedName: String, pin enteredPin: String?) {
        let name = ProfilePolicy.sanitizedName(typedName)
        guard !name.isEmpty, !busy, mayAdd, stremio.viewer?.kids == false else { return }
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        let signOutSeq = stremio.veraSignOutSeq
        busy = true
        problem = nil
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag), signOutSeq == stremio.veraSignOutSeq else {
                busy = false
                return
            }
            let r = await stremio.veraAddViewer(name, pin: enteredPin, expectedGeneration: gen, expectedViewerTag: whoTag)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag), signOutSeq == stremio.veraSignOutSeq else {
                busy = false
                return
            }
            busy = false
            if r?.bool("ok") == true {
                newName = ""
                await load()
            } else if let r, await askPin(r, for: .add(name)) {
                editPin = nil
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
        let nonce = pinPromptNonce
        let signOutSeq = stremio.veraSignOutSeq
        let gen = stremio.profilesLane.generation
        // (the alert just closed has to be gone first: one opened while it's closing never shows)
        try? await Task.sleep(for: .milliseconds(600))
        guard nonce == pinPromptNonce, signOutSeq == stremio.veraSignOutSeq, gen == stremio.profilesLane.generation,
              !busy, pinFor == nil, !adding, !askSignOut else { return true }
        pin = ""
        pinStremio = profile
        if wrong {
            if case .open(let p) = use, profile {
                pinWhy = "That isn't \(p.name)'s PIN. Try again."
            } else {
                pinWhy = profile ? "That isn't the profile's PIN. Try again." : "That isn't the parental PIN. Try again."
            }
        } else {
            pinWhy = answer.string("why")
        }
        pinFor = use
        return true
    }

    private func resetTransientState() {
        pinPromptNonce += 1
        editPin = nil
        editTarget = nil
        pin = ""
        pinFor = nil
        adding = false
        newName = ""
        editing = false
        pickingId = nil
        askSignOut = false
    }
}
