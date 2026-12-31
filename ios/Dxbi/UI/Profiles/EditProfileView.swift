import SwiftUI

/**
 * Edit a profile's name, picture/colour/photo, Kids age rating, PIN, addon permission, autoplay, or delete it
 * (matches Android's `VeraProfileEditor.kt`).
 *
 * Works both when pushed from Profile (`Route.editProfile(id:)`) and when presented modally from `WhoIsWatchingView`.
 */
struct EditProfileView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase

    var id: String
    var initialProfiles: ProfilesData? = nil
    var initialPin: String? = nil
    var onPin: ((String) -> Void)? = nil
    var onFinished: ((Bool) -> Void)? = nil
    /** Opened from Who's watching, which asks again by itself once the profile in use is gone */
    var fromWhoIsWatching = false

    @State private var profiles: ProfilesData?
    @State private var target: ProfileItem?
    @State private var loading = false
    @State private var loadError: String?

    @State private var sessionGeneration = 0
    @State private var sessionViewerTag: String?
    @State private var verifiedPin: String?
    /** Counts each time the PIN was dropped: one that is checked by then isn't kept */
    @State private var pinsForgotten = 0
    @State private var pinInput = ""
    @State private var pinCheckBusy = false
    @State private var pinCheckError: String?

    @State private var name = ""
    @State private var colour: String?
    @State private var icon: String?
    @State private var image: String?
    @State private var photo: String?
    @State private var pictureChanged = false
    @State private var kids = 0
    @State private var pinToOpen = false
    @State private var autoplay = true
    @State private var manageAddons = true
    @State private var stremioPin = false
    @State private var pinSet = false

    @State private var choosingPicture = false
    @State private var settingParentPin = false
    @State private var settingStremioPin = false
    @State private var pinBusy = false
    @State private var confirmDelete = false
    @State private var deletePinWhy: String?
    @State private var deletePinInput = ""
    @State private var problem: String?
    @State private var saving = false
    @State private var finished = false

    private var limited: Bool { profiles?.canManage == false }

    private var trimmedName: String { ProfilePolicy.sanitizedName(name) }

    private var dirty: Bool {
        guard let p = target, let d = profiles else { return false }
        return trimmedName != p.name
            || pictureChanged
            || (!limited && kids != p.kids)
            || (!limited && !d.stremio && pinToOpen != p.pinToOpen)
            || autoplay != p.autoplay
            || (d.stremio && !limited && !p.admin && manageAddons != p.manageAddons)
    }

    private var canSave: Bool {
        dirty && !saving && !trimmedName.isEmpty
    }

    private var pinUpdated: Bool {
        guard let p = target else { return false }
        return stremioPin != p.stremioPin
    }

    private var needsParentalPinGate: Bool {
        guard let d = profiles else { return false }
        return d.canManage && d.editNeedsPin && verifiedPin == nil
    }

    var body: some View {
        Group {
            if loading && profiles == nil {
                Loading(text: "Loading profile…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .screenBackground()
            } else if let loadError {
                EmptyState(symbol: "person.crop.circle.badge.exclamationmark", title: "Can't edit profile", text: loadError) {
                    if profiles == nil {
                        VeraButton(label: "Try again", kind: .primary) { Task { await load() } }
                    }
                    VeraButton(label: "Close") { finish(changed: false) }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .screenBackground()
            } else if needsParentalPinGate {
                parentalPinGate
            } else if let d = profiles, let p = target {
                editorForm(d: d, p: p)
            } else {
                Loading(text: "Loading profile…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .screenBackground()
            }
        }
        .navigationTitle("Edit profile")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(saving || onFinished != nil)
        .toolbar {
            if onFinished != nil {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { finish(changed: pinUpdated) }
                        .disabled(saving)
                }
            }
            if !needsParentalPinGate, target != nil {
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView().tint(Dx.ivory)
                    } else {
                        Button("Save") { save() }
                            .disabled(!canSave)
                    }
                }
            }
        }
        .task { await load() }
        .onChange(of: stremio.profilesLane.generation) { _, _ in closeOnSessionChange() }
        .onChange(of: stremio.veraTag(stremio.viewer)) { _, _ in closeOnSessionChange() }
        .onDisappear { forgetPin() }
        // (the phone may be in other hands when Vera comes back)
        .onChange(of: scenePhase) { _, phase in
            guard phase == .background else { return }
            forgetPin()
            // (what was opened with the PIN doesn't stay open over the question for it)
            if profiles?.canManage == true, profiles?.editNeedsPin == true { closeSheets() }
        }
        .sheet(isPresented: $choosingPicture) {
            if let d = profiles {
                PictureChooserView(
                    profileId: target?.id ?? id,
                    profileName: trimmedName.isEmpty ? (target?.name ?? "") : trimmedName,
                    profiles: d,
                    currentColour: colour,
                    currentIcon: icon,
                    sessionGeneration: sessionGeneration,
                    sessionViewerTag: sessionViewerTag
                ) { pick in
                    pictureChanged = true
                    switch pick {
                    case .image(let url):
                        image = url
                        icon = nil
                        photo = nil
                    case .photo(let data):
                        photo = data
                        icon = nil
                    case .tile(let pickedColour, let pickedIcon):
                        colour = pickedColour
                        icon = pickedIcon
                        image = nil
                        photo = nil
                    }
                }
                .environment(stremio)
            }
        }
        .sheet(isPresented: $settingParentPin) {
            NewPinSheet(stremio: false) { newPin in
                Task { await createParentPin(newPin) }
            }
        }
        .sheet(isPresented: $settingStremioPin) {
            NewPinSheet(stremio: true) { newPin in
                Task { await saveStremioPin(newPin) }
            }
        }
        .alert("Delete \(target?.name ?? "profile")?", isPresented: $confirmDelete) {
            Button("Delete", role: .destructive) { Task { await deleteProfile(withPin: nil) } }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(
                profiles?.stremio == true
                    ? "Their Stremio profile goes: its library, Continue Watching and addons, in Stremio's apps too."
                    : "Their Continue Watching, hidden titles, stats and Home layout go too, on every device."
            )
        }
        .alert(
            "Parental PIN",
            isPresented: Binding(get: { deletePinWhy != nil }, set: { if !$0 { deletePinWhy = nil; deletePinInput = "" } })
        ) {
            SecureField("PIN", text: $deletePinInput).keyboardType(.numberPad)
            Button("Delete", role: .destructive) {
                let typed = ProfilePolicy.sanitizedPin(deletePinInput, maxDigits: 8)
                deletePinInput = ""
                deletePinWhy = nil
                Task { await deleteProfile(withPin: typed) }
            }
            Button("Cancel", role: .cancel) {
                deletePinInput = ""
                deletePinWhy = nil
            }
        } message: {
            Text(deletePinWhy ?? "Deleting a profile needs the parental PIN.")
        }
    }

    // MARK: - Parental PIN Gate

    private var parentalPinGate: some View {
        ScrollView {
            VStack(spacing: VeraSpace.lg) {
                Image(systemName: "lock.fill")
                    .font(.system(size: 30, weight: .semibold))
                    .foregroundStyle(Dx.ivory)
                    .frame(width: 64, height: 64)
                    .background(Dx.surface, in: .circle)
                    .overlay(Circle().strokeBorder(Dx.border))
                    .accessibilityHidden(true)

                VStack(spacing: VeraSpace.xs) {
                    Text("Parental PIN")
                        .veraFont(.editorial)
                        .foregroundStyle(Dx.ivory)
                        .accessibilityAddTraits(.isHeader)
                    Text("Editing profiles needs the parental PIN.")
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                        .multilineTextAlignment(.center)
                }

                SecureField("PIN", text: Binding(
                    get: { pinInput },
                    set: { pinInput = ProfilePolicy.sanitizedPin($0, maxDigits: 8) }
                ))
                .keyboardType(.numberPad)
                .veraField()
                .frame(maxWidth: 260)
                .accessibilityLabel("Parental PIN")
                .onSubmit { Task { await submitEditPin() } }

                if let pinCheckError {
                    Text(pinCheckError)
                        .veraFont(.small)
                        .foregroundStyle(Dx.danger)
                        .multilineTextAlignment(.center)
                }

                VeraButton(label: pinCheckBusy ? "Checking…" : "Unlock", kind: .primary, wide: true) {
                    Task { await submitEditPin() }
                }
                .disabled(pinCheckBusy || pinInput.count < 4)
                .frame(maxWidth: 260)

                VeraButton(label: "Cancel", wide: true) {
                    finish(changed: false)
                }
                .frame(maxWidth: 260)
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.xxxl)
            .frame(maxWidth: .infinity)
        }
        .screenBackground()
    }

    // MARK: - Editor Form

    private func editorForm(d: ProfilesData, p: ProfileItem) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: VeraSpace.lg) {
                HStack {
                    Spacer()
                    Button {
                        VeraHaptics.tick()
                        choosingPicture = true
                    } label: {
                        ZStack(alignment: .bottomTrailing) {
                            ProfileAvatarView(
                                name: trimmedName.isEmpty ? p.name : trimmedName,
                                colour: colour,
                                icon: icon,
                                image: photo ?? image,
                                size: 136,
                                radius: 136 / 5
                            )
                            Image(systemName: "pencil")
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundStyle(Dx.ink)
                                .frame(width: 38, height: 38)
                                .background(Dx.ivory, in: .circle)
                                .overlay(Circle().strokeBorder(Dx.ground, lineWidth: 2))
                                .offset(x: 6, y: 6)
                                .accessibilityHidden(true)
                        }
                        .padding(VeraSpace.sm)
                    }
                    .buttonStyle(VeraPressStyle())
                    .accessibilityLabel("Change picture")
                    .accessibilityHint("Choose a picture, colour, emoji, or photo")
                    Spacer()
                }
                .padding(.top, VeraSpace.sm)

                VStack(alignment: .leading, spacing: VeraSpace.sm) {
                    Text("NAME")
                        .veraFont(.label)
                        .foregroundStyle(Dx.muted)
                        .accessibilityAddTraits(.isHeader)
                    TextField("Name", text: Binding(
                        get: { name },
                        set: { name = String($0.prefix(20)) }
                    ))
                    .textInputAutocapitalization(.words)
                    .autocorrectionDisabled()
                    .disabled(limited)
                    .foregroundStyle(limited ? Dx.muted : Dx.text)
                    .veraField()
                    .accessibilityLabel("Profile name")

                    if limited {
                        Text("Only the main profile can rename profiles, set PINs or kids settings, as in Stremio. Your picture and autoplay are yours to change.")
                            .veraFont(.small)
                            .foregroundStyle(Dx.muted)
                    }
                }

                VStack(alignment: .leading, spacing: 0) {
                    if !limited {
                        editorToggleRow(
                            title: "Kids profile",
                            subtitle: "Only titles rated for their age",
                            isOn: Binding(
                                get: { kids > 0 },
                                set: { on in kids = on ? (d.ages.first?.age ?? 7) : 0 }
                            )
                        )

                        if kids > 0, !d.ages.isEmpty {
                            ScrollView(.horizontal) {
                                HStack(spacing: VeraSpace.sm) {
                                    ForEach(d.ages) { option in
                                        Chip(text: option.label, on: kids == option.age) {
                                            kids = option.age
                                        }
                                    }
                                }
                            }
                            .scrollIndicators(.hidden)
                            .padding(.bottom, VeraSpace.md)
                        }

                        if d.stremio {
                            stremioPinRow(d: d, p: p)
                            if !p.admin {
                                editorToggleRow(
                                    title: "Allow profile to manage addons",
                                    subtitle: "Install and remove addons for this profile",
                                    isOn: $manageAddons
                                )
                            }
                        } else {
                            editorToggleRow(
                                title: "Ask for the PIN",
                                subtitle: pinSet
                                    ? "Before opening this profile, on every device"
                                    : "Before opening this profile (sets a parental PIN first)",
                                isOn: Binding(
                                    get: { pinToOpen },
                                    set: { on in
                                        if on && !pinSet {
                                            settingParentPin = true
                                        } else {
                                            pinToOpen = on
                                        }
                                    }
                                )
                            )
                        }
                    }

                    editorToggleRow(
                        title: "Autoplay next episode",
                        subtitle: "The next episode starts by itself",
                        isOn: $autoplay
                    )
                }

                if let problem {
                    Text(problem)
                        .veraFont(.small)
                        .foregroundStyle(Dx.danger)
                }

                if d.list.count > 1 && !p.admin && !limited {
                    VeraButton(label: "Delete profile", kind: .destructive, wide: true) {
                        confirmDelete = true
                    }
                    .disabled(saving)
                    .padding(.top, VeraSpace.md)
                }
            }
            .frame(maxWidth: 680, alignment: .leading)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.bottom, VeraSpace.xxxl)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .screenBackground()
    }

    private func stremioPinRow(d: ProfilesData, p: ProfileItem) -> some View {
        let canEditPin = ProfilePolicy.canEditStremioPin(limited: limited, mustChoose: d.mustChoose)
        let line = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.sm))
            : AnyLayout(HStackLayout(spacing: VeraSpace.md))
        return line {
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text("PIN")
                    .veraFont(.control)
                    .foregroundStyle(Dx.text)
                Text(
                    stremioPin
                        ? "4 digits to open this profile, in Stremio's apps too"
                        : "Anyone can open this profile"
                )
                .veraFont(.small)
                .foregroundStyle(Dx.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if pinBusy {
                ProgressView().tint(Dx.accent)
            } else if canEditPin {
                if stremioPin {
                    Button("Remove") {
                        VeraHaptics.tick()
                        Task { await removeStremioPin() }
                    }
                    .veraFont(.control)
                    .foregroundStyle(Dx.muted)
                    .frame(minHeight: VeraSize.touch)
                    .padding(.horizontal, VeraSpace.xs)
                }
                Button(stremioPin ? "Change" : "Set a PIN") {
                    VeraHaptics.tick()
                    settingStremioPin = true
                }
                .veraFont(.control)
                .foregroundStyle(Dx.ivory)
                .frame(minHeight: VeraSize.touch)
                .padding(.horizontal, VeraSpace.xs)
            }
        }
        .padding(.vertical, VeraSpace.md)
    }

    private func editorToggleRow(title: String, subtitle: String, isOn: Binding<Bool>) -> some View {
        Toggle(isOn: isOn) {
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text(title)
                    .veraFont(.control)
                    .foregroundStyle(Dx.text)
                Text(subtitle)
                    .veraFont(.small)
                    .foregroundStyle(Dx.muted)
            }
        }
        .tint(Dx.accent)
        .padding(.vertical, VeraSpace.md)
        .frame(minHeight: 56)
    }

    // MARK: - Loading & Actions

    private func load() async {
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        sessionGeneration = gen
        sessionViewerTag = whoTag
        verifiedPin = initialPin
        loadError = nil

        if let provided = initialProfiles {
            applyLoaded(provided)
            return
        }

        loading = true
        let raw = await stremio.veraProfiles()
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        loading = false
        guard let raw else {
            loadError = "Couldn't load profile details right now. Try again in a moment."
            return
        }
        applyLoaded(ProfilesData(raw))
    }

    private func applyLoaded(_ data: ProfilesData) {
        profiles = data
        guard ProfilePolicy.canEditProfiles(mustChoose: data.mustChoose) else {
            loadError = "Choose a profile first to edit profiles."
            return
        }
        guard let p = data.list.first(where: { $0.id == id }) else {
            loadError = "That profile isn't there any more."
            return
        }
        if !data.canManage && p.id != data.current {
            loadError = "Only the main profile can change other profiles, as in Stremio."
            return
        }
        target = p
        name = p.name
        colour = p.colour
        icon = p.icon
        image = p.image
        photo = nil
        pictureChanged = false
        kids = p.kids
        pinToOpen = p.pinToOpen
        autoplay = p.autoplay
        manageAddons = p.manageAddons
        stremioPin = p.stremioPin
        pinSet = data.pinSet
    }

    private func submitEditPin() async {
        let entered = ProfilePolicy.sanitizedPin(pinInput, maxDigits: 8)
        guard entered.count >= 4, !pinCheckBusy else { return }
        let gen = sessionGeneration
        let whoTag = sessionViewerTag
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        pinCheckBusy = true
        pinCheckError = nil
        pinInput = ""
        let forgotten = pinsForgotten
        let r = await stremio.veraPinCheck(entered)
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        pinCheckBusy = false
        guard pinsForgotten == forgotten else { return }
        if r?.bool("ok") == true {
            verifiedPin = entered
            onPin?(entered)
        } else {
            pinCheckError = ProfilePolicy.pinProblem(from: r)
        }
    }

    private func save() {
        guard canSave, let d = profiles, let p = target else { return }
        let gen = sessionGeneration
        let whoTag = sessionViewerTag
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        saving = true
        problem = nil

        var change: JSON = [:]
        if !limited && trimmedName != p.name { change["name"] = trimmedName }
        if pictureChanged && photo == nil {
            change["image"] = image ?? ""
            change["icon"] = icon ?? ""
            change["avatarColour"] = colour ?? ""
        } else if pictureChanged && photo != nil {
            change["avatarColour"] = colour ?? ""
        }
        if !limited && kids != p.kids { change["kids"] = kids }
        if !limited && !d.stremio && pinToOpen != p.pinToOpen { change["pinToOpen"] = pinToOpen }
        if autoplay != p.autoplay { change["autoplay"] = autoplay }
        if d.stremio && !limited && !p.admin && manageAddons != p.manageAddons { change["manageAddons"] = manageAddons }
        let pendingPhoto = photo
        let pin = verifiedPin

        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            var r: JSON? = change.isEmpty
                ? ["ok": true]
                : await stremio.veraSaveProfile(p.id, change: change, pin: pin, expectedGeneration: gen, expectedViewerTag: whoTag)
            if r?.bool("ok") == true, let pendingPhoto {
                guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
                r = await stremio.veraSaveProfilePhoto(p.id, data: pendingPhoto, pin: pin, expectedGeneration: gen, expectedViewerTag: whoTag)
            }
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            saving = false
            guard let r else {
                problem = "Couldn't save right now. Try again in a moment."
                return
            }
            if r.bool("ok") {
                VeraHaptics.confirm()
                finish(changed: true)
            } else if r.bool("needPin") {
                verifiedPin = nil
                problem = "That needs the parental PIN. Close and open Edit again."
            } else if r.bool("wrongPin") {
                verifiedPin = nil
                problem = ProfilePolicy.pinLockoutMessage(from: r) ?? "That needs the parental PIN. Close and open Edit again."
            } else {
                problem = r.text("error") ?? "Couldn't save."
            }
        }
    }

    private func createParentPin(_ newPin: String) async {
        guard !needsParentalPinGate else { return }
        let forgotten = pinsForgotten
        let gen = sessionGeneration
        let whoTag = sessionViewerTag
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        let r = await stremio.veraSetParentPin(newPin, expectedGeneration: gen, expectedViewerTag: whoTag)
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        if r?.bool("ok") == true {
            pinSet = true
            pinToOpen = true
            if pinsForgotten == forgotten {
                verifiedPin = newPin
                onPin?(newPin)
            }
            VeraHaptics.confirm()
        } else {
            problem = r?.text("error") ?? "Couldn't set the PIN."
        }
    }

    private func saveStremioPin(_ newPin: String) async {
        guard !needsParentalPinGate else { return }
        guard let d = profiles, let p = target, ProfilePolicy.canEditStremioPin(limited: limited, mustChoose: d.mustChoose) else { return }
        let gen = sessionGeneration
        let whoTag = sessionViewerTag
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        pinBusy = true
        problem = nil
        let r = await stremio.veraStremioPin(p.id, pin: newPin, expectedGeneration: gen, expectedViewerTag: whoTag)
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        pinBusy = false
        if r?.bool("ok") == true && r?.bool("sent") == true {
            stremioPin = true
            problem = "New PIN sent to Stremio. It can't be checked from here: try it once."
        } else if r?.bool("ok") == true {
            stremioPin = true
            VeraHaptics.confirm()
        } else {
            problem = r?.text("error") ?? "Couldn't set the PIN."
        }
    }

    private func removeStremioPin() async {
        guard let d = profiles, let p = target, ProfilePolicy.canEditStremioPin(limited: limited, mustChoose: d.mustChoose) else { return }
        let gen = sessionGeneration
        let whoTag = sessionViewerTag
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        pinBusy = true
        problem = nil
        let r = await stremio.veraStremioPin(p.id, pin: "", expectedGeneration: gen, expectedViewerTag: whoTag)
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        pinBusy = false
        if r?.bool("ok") == true {
            stremioPin = false
            VeraHaptics.confirm()
        } else {
            problem = r?.text("error") ?? "Couldn't remove the PIN."
        }
    }

    private func deleteProfile(withPin: String?) async {
        guard let p = target else { return }
        let gen = sessionGeneration
        let whoTag = sessionViewerTag
        let signOutSeq = stremio.veraSignOutSeq
        let wasActive = stremio.viewer?.id == p.id
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        saving = true
        problem = nil
        let r = await stremio.veraRemoveProfile(p.id, pin: withPin ?? verifiedPin, expectedGeneration: gen, expectedViewerTag: whoTag)
        // Note: if deleting the active profile succeeded, veraRemoveProfile called veraOnViewerSwitch(to: nil)
        if r?.bool("ok") == true, signOutSeq == stremio.veraSignOutSeq {
            saving = false
            VeraHaptics.confirm()
            if wasActive, !fromWhoIsWatching {
                // From Profile or the setup guide: force App.swift's startup gate so a locked successor (`mustChoose`) is never exposed
                stremio.veraRequireViewerRecheck()
            }
            finish(changed: true)
            return
        }
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        saving = false
        guard let r else {
            problem = "Couldn't delete right now. Try again in a moment."
            return
        }
        if r.bool("needPin") {
            deletePinWhy = r.text("why") ?? "Deleting a profile needs the parental PIN."
        } else if r.bool("wrongPin") {
            problem = ProfilePolicy.pinProblem(from: r)
        } else {
            problem = r.text("error") ?? "Couldn't delete."
        }
    }

    private func closeOnSessionChange() {
        verifiedPin = nil
        pinInput = ""
        deletePinInput = ""
        closeSheets()
        saving = false
        pinBusy = false
        pinCheckBusy = false
        guard !finished else { return }
        finished = true
        if onFinished != nil {
            onFinished?(false)
        } else {
            dismiss()
        }
    }

    private func closeSheets() {
        choosingPicture = false
        settingParentPin = false
        settingStremioPin = false
        confirmDelete = false
        deletePinWhy = nil
    }

    private func forgetPin() {
        pinsForgotten += 1
        verifiedPin = nil
        pinInput = ""
        deletePinInput = ""
    }

    private func finish(changed: Bool) {
        verifiedPin = nil
        guard !finished else { return }
        finished = true
        if let onFinished {
            onFinished(changed)
        } else {
            dismiss()
        }
    }
}
