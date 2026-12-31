import SwiftUI
import UIKit

/**
 * First-time Setup Wizard gate hosted around the main tabs inside `RootView` (matching Android's `VeraSetupGate`).
 *
 * - For already-signed-in installs (or accounts that already finished setup on this device), evaluates
 *   synchronously on the first frame to `.none` with zero flicker or extra calls.
 * - For accounts that just came through Sign-in (or resumed mid-wizard), fetches Vera-specific account
 *   signals in parallel under a single 2s ceiling, then opens either the 1-step Returning summary or
 *   the full Setup Wizard.
 * - Never opens automatically on PIN-locked (`mustChoose`) or Kids profiles (`SetupWizardSpec.lean`).
 */
struct SetupGateView<Content: View>: View {
    @Environment(Stremio.self) private var stremio
    @Binding var active: Bool
    @Binding var dismissedKey: String?
    @ViewBuilder var content: () -> Content

    @State private var store = SetupStore.shared
    @State private var resolvedKey: String?
    @State private var entryMode: SetupEntryMode?
    @State private var resumeStep: SetupWizardStep?
    @State private var initialSettings: [Setting]?
    @State private var initialProfiles: JSON?

    private var storageKey: String? {
        SetupRules.accountStorageKey(account: stremio.account, guest: stremio.guest)
    }

    private var signedIn: Bool { stremio.account?.signedIn == true }
    /** Who is asked about: another viewer meanwhile is asked about anew */
    private var viewerSession: String { SetupRules.viewerSession(stremio) }
    private var completed: Bool { storageKey.map { store.isCompleted($0) } == true }
    private var dismissed: Bool { storageKey != nil && dismissedKey == storageKey }
    private var wizardAlreadyOpen: Bool {
        resolvedKey == storageKey && (entryMode == .full || entryMode == .returning)
    }

    private var needsEvaluation: Bool {
        guard let key = storageKey, !completed, !dismissed else { return false }
        return wizardAlreadyOpen || store.needsInitialEvaluation(for: key)
    }

    var body: some View {
        Group {
            if !needsEvaluation {
                content()
            } else if let key = storageKey, resolvedKey == key, let mode = entryMode {
                if mode == .none {
                    content()
                } else {
                    SetupWizardView(
                        initialStep: resolvedStartStep(for: mode),
                        explicitReopen: false,
                        storageKey: key,
                        prefetchedProfiles: initialProfiles,
                        prefetchedSettings: initialSettings,
                        onDone: {
                            store.markCompleted(for: key)
                            leave(key)
                        },
                        onLeave: {
                            // (at the Kids lock: from here on it's Profile → Setup guide)
                            store.clearPending()
                            leave(key)
                        }
                    )
                    .toasts()
                }
            } else {
                checkingScreen
                    .toasts()
            }
        }
        .onChange(of: storageKey, initial: true) { oldKey, newKey in
            if oldKey != newKey {
                resolvedKey = nil
                entryMode = nil
                initialSettings = nil
                initialProfiles = nil
                resumeStep = newKey.flatMap { store.pendingStep(for: $0) }
            } else if resumeStep == nil && resolvedKey == nil {
                resumeStep = newKey.flatMap { store.pendingStep(for: $0) }
            }
            syncActive()
        }
        .onChange(of: needsEvaluation, initial: true) { _, _ in syncActive() }
        // (set up here before: there's nothing to ask, and the next account isn't one that just came in)
        .onChange(of: completed && store.snapshot.justEntered, initial: true) { _, stale in
            if stale { store.clearJustEntered() }
        }
        .onChange(of: entryMode) { _, _ in syncActive() }
        .task(id: "\(storageKey ?? ""):\(stremio.ready):\(needsEvaluation):\(viewerSession)") {
            guard needsEvaluation, let key = storageKey else { return }
            // (one that was cut off, as when the page went away, says nothing: it's asked again)
            guard resolvedKey != key else { return }
            guard stremio.ready else {
                // Offline, or a page that doesn't start: nobody is kept from Vera, it's asked the next time it opens
                try? await Task.sleep(for: SetupRules.pageWait)
                guard !Task.isCancelled else { return }
                leave(key)
                resolvedKey = key
                return
            }
            await evaluate(for: key)
        }
    }

    private var checkingScreen: some View {
        VStack(spacing: VeraSpace.xl) {
            LumiCompanion(mood: .loading, size: 104)
            ProgressView().tint(Dx.accent)
            Text("Checking your setup…")
                .veraFont(.body)
                .foregroundStyle(Dx.muted)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .screenBackground()
    }

    private func resolvedStartStep(for mode: SetupEntryMode) -> SetupWizardStep {
        if mode == .full, let resumeStep, resumeStep != .returning {
            return resumeStep
        }
        return SetupRules.initialStep(for: mode) ?? .addons
    }

    private func syncActive() {
        let shouldHold: Bool
        if !needsEvaluation {
            shouldHold = false
        } else if let key = storageKey, resolvedKey == key, entryMode == SetupEntryMode.none {
            shouldHold = false
        } else {
            shouldHold = true
        }
        if active != shouldHold { active = shouldHold }
    }

    private func leave(_ key: String) {
        dismissedKey = key
        entryMode = SetupEntryMode.none
        active = false
    }

    private func evaluate(for key: String) async {
        let wasJustEntered = store.snapshot.justEntered
        let pending = resumeStep ?? store.pendingStep(for: key)
        if resumeStep == nil, let pending { resumeStep = pending }
        let isSignedIn = signedIn
        let isGuest = stremio.guest
        let session = viewerSession

        var results = await askSignals(signedIn: isSignedIn)
        // (a page that just started can be busy for longer: without its answer everyone looks new)
        for _ in 0..<2 where !heard(results) && !Task.isCancelled && stremio.ready && viewerSession == session {
            results = await askSignals(signedIn: isSignedIn)
        }
        // (it started again meanwhile: this is asked again once it's back)
        guard !Task.isCancelled, stremio.ready, storageKey == key, viewerSession == session else { return }
        guard heard(results) else {
            // Nobody is taken for new on a guess: asked again the next time Vera opens
            leave(key)
            resolvedKey = key
            return
        }

        // (a page that is still busy: Who's watching asked the same just before)
        let freshProfiles = results.profiles ?? stremio.recentProfiles
        let settings = results.settings ?? []
        let shareState = results.shareState
        initialProfiles = freshProfiles
        initialSettings = results.settings

        let hasDbKey = settings.contains { s in
            SetupRules.dbKeySet.contains(s.key)
                && (!s.textValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !s.sharedBy.isEmpty)
        }
        let hasShareLink = !(stremio.profilesLane.shareNote ?? "").isEmpty
            || !(shareState?.objects("links").isEmpty ?? true)
            || !(shareState?.objects("from").isEmpty ?? true)

        var currentKids = stremio.viewer?.kids == true
        if !currentKids, let freshProfiles {
            let currentId = freshProfiles.string("current")
            if let match = freshProfiles.objects("list").map(ProfileItem.init).first(where: { $0.id == currentId }),
               match.isKids {
                currentKids = true
            }
        }
        // (only a new answer can say that: the one before was maybe asked before someone was picked)
        let mustChoose = results.profiles?.bool("mustChoose") == true

        let signals = SetupRules.buildAccountSignals(
            profiles: freshProfiles,
            hasDbKey: hasDbKey,
            hasShareLink: hasShareLink
        )
        let decision = SetupRules.decideEntry(
            SetupEntryContext(
                ready: true,
                signedIn: isSignedIn,
                guest: isGuest,
                mustChoose: mustChoose,
                isKids: currentKids,
                kidsUnlocked: false,
                justEntered: wasJustEntered,
                pending: pending != nil,
                completed: store.isCompleted(key),
                explicitReopen: false,
                signals: signals
            )
        )
        if decision == .none {
            // (a Kids profile is never set up: without this every start would check again)
            if currentKids { store.clearPending() } else { store.clearJustEntered() }
            dismissedKey = key
            active = false
        } else {
            active = true
        }
        entryMode = decision
        resolvedKey = key
    }

    private func heard(_ results: SetupEvalResults) -> Bool {
        results.settings != nil && (results.profiles ?? stremio.recentProfiles) != nil
    }

    private func askSignals(signedIn isSignedIn: Bool) async -> SetupEvalResults {
        let results = SetupEvalResults()
        let pTask = Task { @MainActor in
            if let p = await stremio.veraProfiles() { results.profiles = p }
        }
        let sTask = Task { @MainActor in
            if let s = await stremio.answeredSettings() { results.settings = s }
        }
        let shTask: Task<Void, Never>? = isSignedIn ? Task { @MainActor in
            results.shareState = await stremio.veraShare("State")
        } : nil

        // Fetch profiles, settings, and share links in parallel under a single 2s ceiling.
        // Each result assigns as it arrives so a slow source never discards faster answers.
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            let gate = SetupContinuationGate(cont)
            let work = Task { @MainActor in
                await pTask.value
                await sTask.value
                await shTask?.value
                gate.finish()
            }
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(2))
                work.cancel()
                pTask.cancel()
                sTask.cancel()
                shTask?.cancel()
                gate.finish()
            }
        }
        return results
    }
}

/** Mutable main-actor container for parallel setup-signal fetches (avoids captured local vars in `Task`). */
@MainActor
private final class SetupEvalResults {
    var profiles: JSON?
    var settings: [Setting]?
    var shareState: JSON?
}

/** One-shot main-actor continuation gate so the 2s timeout race resumes the continuation exactly once. */
@MainActor
private final class SetupContinuationGate {
    private var continuation: CheckedContinuation<Void, Never>?

    init(_ continuation: CheckedContinuation<Void, Never>) {
        self.continuation = continuation
    }

    func finish() {
        continuation?.resume()
        continuation = nil
    }
}

// MARK: - Full-Screen Setup Wizard

/** Full-screen first-time Setup Wizard (also reopenable from Profile -> Help -> Setup guide). */
struct SetupWizardView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase

    var initialStep: SetupWizardStep = .addons
    var explicitReopen: Bool = true
    var storageKey: String? = nil
    var prefetchedProfiles: JSON? = nil
    var prefetchedSettings: [Setting]? = nil
    var onDone: (() -> Void)? = nil
    /** Left at the Kids lock: not done yet */
    var onLeave: (() -> Void)? = nil

    @State private var step: SetupWizardStep
    @State private var profilesJson: JSON?
    @State private var profilesReloads = 0
    @State private var profilesFailed = false
    @State private var settingsList: [Setting]?
    @State private var settingsReloads = 0
    @State private var settingsFailed = false

    @State private var lookStore = VeraLumiLook.shared
    @State private var lumiTab: LumiCustomiseSlot = .body

    // Sub-flows hosted in place inside the wizard
    @State private var showShareEnter = false
    @State private var showAddons = false
    @State private var editPin: String?
    /** Counts each time the PIN was dropped: one that is checked by then isn't kept */
    @State private var pinsForgotten = 0
    @State private var editTarget: ProfileItem?
    @State private var showAddProfile = false
    @State private var showSetPin = false
    @State private var editingDbKey: SetupDbKeyInfo?

    init(
        initialStep: SetupWizardStep = .addons,
        explicitReopen: Bool = true,
        storageKey: String? = nil,
        prefetchedProfiles: JSON? = nil,
        prefetchedSettings: [Setting]? = nil,
        onDone: (() -> Void)? = nil,
        onLeave: (() -> Void)? = nil
    ) {
        self.initialStep = initialStep
        self.explicitReopen = explicitReopen
        self.storageKey = storageKey
        self.prefetchedProfiles = prefetchedProfiles
        self.prefetchedSettings = prefetchedSettings
        self.onDone = onDone
        self.onLeave = onLeave
        self._step = State(initialValue: initialStep)
        self._profilesJson = State(initialValue: prefetchedProfiles)
        self._settingsList = State(initialValue: prefetchedSettings)
    }

    private var signedIn: Bool { stremio.account?.signedIn == true }
    /** (the page's own list can know it a moment sooner) */
    private var isKids: Bool { stremio.viewer?.kids == true || profilesData?.currentProfile?.isKids == true }
    private var effectiveKey: String? {
        storageKey ?? SetupRules.accountStorageKey(account: stremio.account, guest: stremio.guest)
    }

    /** The first time too: the profile in use can be made a Kids profile in step 2 */
    private var needsKidsGate: Bool {
        (explicitReopen && stremio.viewer == nil) || (isKids && !stremio.profilesLane.kidsUnlocked)
    }

    private var profilesData: ProfilesData? {
        profilesJson.map(ProfilesData.init)
    }

    private var kidsUnlocked: Bool { !needsKidsGate }
    private var mustChoose: Bool { profilesData?.mustChoose == true }

    private var reopenAllowed: Bool {
        guard explicitReopen else { return true }
        return SetupRules.decideEntry(
            SetupEntryContext(
                // (it's open already: a page that starts again is waited for in here)
                ready: true,
                signedIn: signedIn,
                guest: stremio.guest,
                mustChoose: mustChoose,
                isKids: isKids,
                kidsUnlocked: kidsUnlocked,
                justEntered: false,
                pending: false,
                completed: false,
                explicitReopen: true,
                signals: .empty
            )
        ) == .full
    }

    /** Whose wizard this is: a change of it asks for the profiles and settings again */
    private var viewerSession: String {
        SetupRules.viewerSession(stremio)
    }
    private var canManage: Bool { profilesData?.canManage ?? true }
    private var activeSteps: [SetupWizardStep] { SetupRules.steps(signedIn: signedIn, canManage: canManage) }
    /** The addons of who is watching now: a list of the viewer before says nothing */
    private var addonBundle: SetupAddonBundle? {
        stremio.veraAddonBundle.flatMap { SetupRules.belongs($0, to: stremio.viewer?.id) ? $0 : nil }
    }
    private var settledAddons: [SetupAddonDescriptor] { addonBundle?.addons ?? [] }
    private var streamAddons: [SetupAddonDescriptor] { SetupRules.streamAddons(of: settledAddons) }
    private var addonsSettled: Bool { addonBundle?.settled == true }

    var body: some View {
        Group {
            if needsKidsGate {
                KidsPinGateView(
                    reason: "Setup guide needs the parental PIN.",
                    onUnlocked: {
                        profilesReloads += 1
                        settingsReloads += 1
                    },
                    onCancel: { if let onLeave { onLeave() } else { closeWizard() } }
                )
            } else if !reopenAllowed {
                EmptyState(
                    symbol: "lock.fill",
                    title: "Setup guide isn't available",
                    text: "Unlock your profile first to open the setup guide."
                ) {
                    VeraButton(label: "Back", wide: true) { closeWizard() }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .screenBackground()
            } else {
                wizardContent
            }
        }
        .navigationTitle("Setup guide")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(needsKidsGate ? .visible : .hidden, for: .navigationBar)
        .toolbar(needsKidsGate ? .visible : .hidden, for: .tabBar)
        .task(id: "\(profilesReloads):\(needsKidsGate):\(viewerSession):\(stremio.ready)") {
            guard !needsKidsGate, stremio.ready else { return }
            if profilesJson == nil || profilesReloads > 0 {
                profilesFailed = false
                let session = stremio.profileWriteSession
                let fresh = await stremio.veraProfiles()
                guard !Task.isCancelled, stremio.profileWriteSession == session else { return }
                if let fresh { profilesJson = fresh } else { profilesFailed = true }
                // Locked again, as after the page started anew: Who's watching asks, and the guide goes on after it
                if !explicitReopen, fresh?.bool("mustChoose") == true {
                    closeSheets()
                    stremio.veraRequireViewerRecheck()
                }
            }
        }
        .task(id: "\(settingsReloads):\(needsKidsGate):\(viewerSession):\(stremio.ready)") {
            guard !needsKidsGate, stremio.ready else { return }
            if settingsList == nil || settingsReloads > 0 {
                settingsFailed = false
                let session = stremio.profileWriteSession
                let fresh = await stremio.answeredSettings()
                guard !Task.isCancelled, stremio.profileWriteSession == session else { return }
                guard let fresh else {
                    settingsFailed = true
                    return
                }
                if !fresh.isEmpty || settingsList == nil {
                    settingsList = fresh
                }
            }
        }
        .onChange(of: "\(stremio.ready):\(viewerSession)", initial: true) { _, _ in
            if addonBundle == nil, stremio.ready { stremio.page.resend() }
        }
        // (a page that started anew may say something else about who may open what)
        .onChange(of: stremio.ready) { _, ready in
            guard ready else { return }
            profilesReloads += 1
            settingsReloads += 1
        }
        .onChange(of: "\(signedIn):\(canManage):\(step.rawValue)") { _, _ in
            if step != .returning && !SetupRules.isActiveFullStep(step, signedIn: signedIn, canManage: canManage) {
                step = .apiKeys
            }
        }
        .onChange(of: step, initial: true) { _, current in
            if !explicitReopen, let key = effectiveKey, current != .returning {
                SetupStore.shared.setPendingStep(current, for: key)
            }
        }
        .onChange(of: viewerSession) { _, _ in
            closeSheets()
            // (another viewer's from here on)
            profilesJson = nil
            settingsList = nil
            // (counted, since the loading may have looked just before and found the old ones still there)
            profilesReloads += 1
            settingsReloads += 1
        }
        // (locked again, as after the page went away: nothing stays open over the lock)
        .onChange(of: needsKidsGate || !reopenAllowed) { _, locked in if locked { closeSheets() } }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .background else { return }
            editPin = nil
            pinsForgotten += 1
        }
        .fullScreenCover(isPresented: $showShareEnter, onDismiss: {
            stremio.loadAddons()
            settingsReloads += 1
        }) {
            ShareEnterView(
                generation: stremio.profilesLane.generation,
                viewerTag: stremio.veraTag(stremio.viewer),
                onClose: { showShareEnter = false },
                onFinished: {
                    showShareEnter = false
                    stremio.loadAddons()
                    settingsReloads += 1
                    if let next = SetupRules.nextStep(after: .addons, signedIn: signedIn, canManage: canManage) {
                        move(to: next)
                    } else {
                        finishWizard()
                    }
                }
            )
            .toasts()
            .environment(stremio)
        }
        .fullScreenCover(isPresented: $showAddons, onDismiss: {
            stremio.loadAddons()
        }) {
            NavigationStack {
                AddonsView()
                    .toolbar {
                        ToolbarItem(placement: .topBarLeading) {
                            Button("Done") { showAddons = false }
                        }
                    }
            }
            .toasts()
            .environment(stremio)
        }
        .fullScreenCover(item: $editTarget) { target in
            NavigationStack {
                EditProfileView(
                    id: target.id,
                    initialProfiles: profilesData,
                    initialPin: editPin,
                    onPin: { editPin = $0 },
                    onFinished: { changed in
                        editTarget = nil
                        if changed {
                            profilesReloads += 1
                        }
                    }
                )
            }
            .toasts()
            .environment(stremio)
        }
        .sheet(isPresented: $showAddProfile, onDismiss: {
            // (also one that was added and then left at that)
            profilesReloads += 1
        }) {
            if let d = profilesData {
                AddProfileWizardSheet(
                    ages: d.ages,
                    initialPin: editPin,
                    onVerifiedPin: { editPin = $0 },
                    onAdded: { showAddProfile = false }
                )
                .environment(stremio)
            }
        }
        .sheet(isPresented: $showSetPin) {
            NewPinSheet(stremio: false) { newPin in
                let session = stremio.profileWriteSession
                guard !needsKidsGate, stremio.canWriteProfile(for: session) else { return }
                let forgotten = pinsForgotten
                Task {
                    let r = await stremio.veraSetParentPin(newPin)
                    guard stremio.profileWriteSession == session else { return }
                    if r?.bool("ok") == true {
                        if pinsForgotten == forgotten { editPin = newPin }
                        profilesReloads += 1
                        VeraHaptics.confirm()
                        stremio.show("Parental PIN set.")
                    } else {
                        stremio.show(r?.text("error") ?? "Couldn't set the PIN.")
                    }
                }
            }
        }
        .sheet(item: $editingDbKey) { info in
            let currentSetting = (settingsList ?? []).first { $0.key == info.key }
            SetupApiKeySheet(
                info: info,
                currentValue: currentSetting?.textValue ?? "",
                sharedBy: currentSetting?.sharedBy ?? ""
            ) { value in
                let clean = value.trimmingCharacters(in: .whitespacesAndNewlines)
                let encoded = Json.encode(clean)
                let session = stremio.profileWriteSession
                guard !needsKidsGate, stremio.canWriteProfile(for: session) else { return false }
                let ok = await stremio.saveSettingChecked(info.key, json: encoded)
                if ok, stremio.profileWriteSession == session {
                    if var list = settingsList, let idx = list.firstIndex(where: { $0.key == info.key }) {
                        list[idx].value = encoded
                        settingsList = list
                    }
                    settingsReloads += 1
                }
                return ok
            }
            .environment(stremio)
        }
    }

    private var wizardContent: some View {
        VStack(spacing: 0) {
            topBar

            Group {
                switch step {
                case .returning:
                    ReturningStep(
                        profiles: profilesData,
                        streamAddons: streamAddons,
                        settingsList: settingsList,
                        lumiAppearance: lookStore.appearance,
                        onStartWatching: { finishWizard() },
                        onReviewSetup: {
                            VeraHaptics.tick()
                            move(to: .addons)
                        }
                    )

                case .addons:
                    AddonsStep(
                        signedIn: signedIn,
                        isKids: isKids,
                        kidsUnlocked: kidsUnlocked,
                        addonsSettled: addonsSettled,
                        streamAddons: streamAddons,
                        totalAddonCount: settledAddons.count,
                        onUseShareCode: { showShareEnter = true },
                        onBrowseAddons: {
                            stremio.loadAddons()
                            showAddons = true
                        },
                        onContinue: {
                            if let next = SetupRules.nextStep(after: .addons, signedIn: signedIn, canManage: canManage) {
                                move(to: next)
                            } else {
                                finishWizard()
                            }
                        }
                    )

                case .profile:
                    ProfileStep(
                        profiles: profilesData,
                        failed: profilesFailed,
                        onRetry: { profilesReloads += 1 },
                        onEdit: { editTarget = $0 },
                        onAddProfile: { showAddProfile = true },
                        onSetPin: { showSetPin = true },
                        onContinue: {
                            if let next = SetupRules.nextStep(after: .profile, signedIn: signedIn, canManage: canManage) {
                                move(to: next)
                            } else {
                                finishWizard()
                            }
                        }
                    )

                case .apiKeys:
                    ApiKeysStep(
                        settingsList: settingsList,
                        failed: settingsFailed,
                        onRetry: { settingsReloads += 1 },
                        onEditKey: { editingDbKey = $0 },
                        onContinue: {
                            if let next = SetupRules.nextStep(after: .apiKeys, signedIn: signedIn, canManage: canManage) {
                                move(to: next)
                            } else {
                                finishWizard()
                            }
                        }
                    )

                case .lumi:
                    LumiStep(
                        appearance: lookStore.appearance,
                        startScreenStyle: lookStore.startScreenStyle,
                        activeTab: $lumiTab,
                        onChange: { lookStore.appearance = $0 },
                        onUseFlare: { lookStore.startScreenStyle = "lumi_flare" },
                        onFinish: { finishWizard() }
                    )
                }
            }
            .id(step)
            .transition(.opacity)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .screenBackground()
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: step)
    }

    private var topBar: some View {
        let prev = SetupRules.prevStep(before: step, signedIn: signedIn, canManage: canManage)
        let canGoBack = prev != nil || explicitReopen
        let stepPosition = activeSteps.firstIndex(of: step)
        let showTrailing = step != .returning && (explicitReopen || step != .lumi)

        return HStack(spacing: VeraSpace.sm) {
            if canGoBack {
                Button {
                    if let prev {
                        VeraHaptics.tick()
                        move(to: prev)
                    } else if explicitReopen {
                        VeraHaptics.tick()
                        closeWizard()
                    }
                } label: {
                    Image(systemName: prev == nil ? "xmark" : "chevron.left")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(Dx.text)
                        .frame(width: VeraSize.touch, height: VeraSize.touch)
                        .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.92))
                .accessibilityLabel(prev == nil ? "Close setup" : "Previous step")
            } else {
                Spacer().frame(width: VeraSize.touch, height: VeraSize.touch)
            }

            if step != .returning, let stepPosition {
                HStack(spacing: VeraSpace.xs) {
                    ForEach(Array(activeSteps.enumerated()), id: \.offset) { idx, _ in
                        Capsule()
                            .fill(idx <= stepPosition ? Dx.ivory : Dx.hairline)
                            .frame(maxWidth: .infinity)
                            .frame(height: VeraSize.progress)
                    }
                }
                .padding(.horizontal, VeraSpace.sm)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Step \(stepPosition + 1) of \(activeSteps.count)")
            } else {
                Spacer()
            }

            if showTrailing {
                Button {
                    finishWizard()
                } label: {
                    Text(explicitReopen ? "Done" : "Skip")
                        .veraFont(.label)
                        .foregroundStyle(Dx.muted)
                        .padding(.horizontal, VeraSpace.sm)
                        .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch)
                        .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.95))
            } else {
                Spacer().frame(width: VeraSize.touch, height: VeraSize.touch)
            }
        }
        .padding(.horizontal, VeraSpace.sm)
        .padding(.vertical, VeraSpace.xs)
        .frame(minHeight: 52)
        .frame(maxWidth: 680)
        .frame(maxWidth: .infinity)
    }

    private func move(to next: SetupWizardStep) {
        withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui))) {
            step = next
        }
        // (what didn't come before: a busy page may answer now)
        if profilesJson == nil { profilesReloads += 1 }
        if settingsList == nil { settingsReloads += 1 }
        // (once the step is there: VoiceOver starts at its top)
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(400))
            UIAccessibility.post(notification: .screenChanged, argument: nil)
        }
    }

    private func closeSheets() {
        editPin = nil
        editTarget = nil
        showShareEnter = false
        showAddons = false
        showAddProfile = false
        showSetPin = false
        editingDbKey = nil
    }

    private func finishWizard() {
        VeraHaptics.confirm()
        if !explicitReopen, let key = effectiveKey {
            SetupStore.shared.markCompleted(for: key)
        }
        closeWizard()
    }

    private func closeWizard() {
        if let onDone {
            onDone()
        } else {
            dismiss()
        }
    }
}

// MARK: - Step 0: Returning Account Summary ("Welcome back")

private struct ReturningStep: View {
    var profiles: ProfilesData?
    var streamAddons: [SetupAddonDescriptor]
    var settingsList: [Setting]?
    var lumiAppearance: LumiAppearance
    var onStartWatching: () -> Void
    var onReviewSetup: () -> Void

    private var activeProfile: ProfileItem? {
        profiles?.currentProfile ?? profiles?.list.first
    }

    private var profileLine: String {
        let count = profiles?.list.count ?? 1
        if count > 1 { return "\(count) profiles on this account" }
        if let name = activeProfile?.name, !name.isEmpty { return name }
        return "1 profile ready"
    }

    private var addonLine: String {
        switch streamAddons.count {
        case 0: return "No stream addons installed yet"
        case 1: return "1 stream addon (\(streamAddons[0].name))"
        default: return "\(streamAddons.count) stream addons ready"
        }
    }

    private var keysLine: String {
        guard let settingsList else { return "Couldn't check yet" }
        let added = SetupRules.dbKeys.filter { info in
            guard let s = settingsList.first(where: { $0.key == info.key }) else { return false }
            return !s.textValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !s.sharedBy.isEmpty
        }
        return added.isEmpty ? "Not added" : added.map(\.name).joined(separator: " · ")
    }

    private var lumiLine: String {
        lumiAppearance.isDefault ? "Default look" : lumiAppearance.summaryLabel()
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    LumiCompanion(mood: .idle, size: 88)
                        .padding(.top, VeraSpace.lg)
                        .padding(.bottom, VeraSpace.lg)

                    let greeting = activeProfile.flatMap { $0.name.isEmpty ? nil : "Welcome back, \($0.name)" } ?? "Welcome back"
                    Text(greeting)
                        .veraFont(.screen)
                        .foregroundStyle(Dx.ivory)
                        .accessibilityAddTraits(.isHeader)

                    Text("Your Vera setup came along with your Stremio account.")
                        .veraFont(.body)
                        .foregroundStyle(Dx.muted)
                        .padding(.top, VeraSpace.sm)

                    WizardCard {
                        WizardSummaryRow(icon: "person.crop.circle", title: "Profiles", value: profileLine)
                        WizardDivider()
                        WizardSummaryRow(icon: "puzzlepiece.extension", title: "Addons", value: addonLine)
                        WizardDivider()
                        WizardSummaryRow(icon: "key", title: "Database keys", value: keysLine)
                        WizardDivider()
                        WizardSummaryRow(icon: "paintbrush", title: "Lumi", value: lumiLine)
                    }
                    .padding(.top, VeraSpace.xxl)
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.bottom, VeraSpace.xxl)
                .frame(maxWidth: 680, alignment: .leading)
                .frame(maxWidth: .infinity)
            }

            VStack(spacing: VeraSpace.sm) {
                VeraButton(label: "Start watching", kind: .primary, wide: true) { onStartWatching() }
                VeraButton(label: "Review setup", wide: true) { onReviewSetup() }
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.top, VeraSpace.sm)
            .padding(.bottom, VeraSpace.lg)
            .frame(maxWidth: 680)
        }
        .frame(maxWidth: .infinity)
    }
}

// MARK: - Step 1: Addons & Share Setup Code

private struct AddonsStep: View {
    var signedIn: Bool
    var isKids: Bool
    var kidsUnlocked: Bool
    var addonsSettled: Bool
    var streamAddons: [SetupAddonDescriptor]
    var totalAddonCount: Int
    var onUseShareCode: () -> Void
    var onBrowseAddons: () -> Void
    var onContinue: () -> Void

    private var canShare: Bool {
        SetupRules.canUseShareCode(signedIn: signedIn, isKids: isKids, kidsUnlocked: kidsUnlocked)
    }

    private var hasStreams: Bool { !streamAddons.isEmpty }
    private var note: String? { hasStreams ? nil : "You can add or change addons anytime under Profile → Addons." }

    private var statusTitle: String {
        if hasStreams {
            return streamAddons.count == 1 ? "1 stream addon ready" : "\(streamAddons.count) stream addons ready"
        }
        return addonsSettled ? "No stream addons yet" : "Checking your addons…"
    }

    private var statusDetail: String {
        if hasStreams {
            let names = streamAddons.prefix(4).map { $0.name.isEmpty ? $0.addonId : $0.name }
            let extra = streamAddons.count - names.count
            return extra > 0 ? names.joined(separator: " · ") + " · +\(extra) more" : names.joined(separator: " · ")
        }
        if !addonsSettled {
            return "Reading the addons on your account."
        }
        if totalAddonCount > 0 {
            return "You have catalog addons, but none that supply streams yet. Use a friend's Share code or add your own below."
        }
        return "Bring a friend's setup with a Share code, or browse addons to add your own."
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    WizardStepHeading(
                        title: "Your addons",
                        subtitle: "Vera plays through your Stremio addons — it adds no stream sources of its own."
                    )

                    WizardCard {
                        VStack(alignment: .leading, spacing: VeraSpace.sm) {
                            HStack(spacing: VeraSpace.sm) {
                                Image(systemName: hasStreams ? "checkmark.circle.fill" : "puzzlepiece.extension")
                                    .font(.system(size: 18, weight: .semibold))
                                    .foregroundStyle(hasStreams ? Dx.ok : Dx.muted)
                                    .accessibilityHidden(true)
                                Text(statusTitle)
                                    .veraFont(.control)
                                    .monospacedDigit()
                                    .foregroundStyle(Dx.text)
                            }
                            Text(statusDetail)
                                .veraFont(.small)
                                .foregroundStyle(Dx.muted)
                        }
                        .padding(VeraSpace.lg)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.top, VeraSpace.xl)

                    WizardCard {
                        if canShare {
                            WizardActionRow(
                                icon: "person.2.badge.plus",
                                title: "Use a Share setup code",
                                subtitle: "Copy a friend's addons, Home and settings with an 8-character code",
                                action: onUseShareCode
                            )
                            WizardDivider()
                        }
                        WizardActionRow(
                            icon: "puzzlepiece.extension",
                            title: "Browse addons",
                            subtitle: "Install community addons or paste an addon manifest URL",
                            action: onBrowseAddons
                        )
                    }
                    .padding(.top, VeraSpace.lg)

                    if !signedIn {
                        Text("Sign in with a Stremio account in Profile to use Share codes and keep addons synced across devices.")
                            .veraFont(.small)
                            .foregroundStyle(Dx.muted)
                            .padding(.top, VeraSpace.md)
                    }
                    WizardStepNote(text: note, inPage: true)
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.bottom, VeraSpace.xxl)
                .frame(maxWidth: 680, alignment: .leading)
                .frame(maxWidth: .infinity)
            }

            WizardStepFooter(
                note: note,
                primaryLabel: hasStreams ? "Continue" : "Continue without stream addons",
                onPrimary: onContinue
            )
        }
        .frame(maxWidth: .infinity)
    }
}

// MARK: - Step 2: Your Profile & Optional Kids / PIN

private struct ProfileStep: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var profiles: ProfilesData?
    var failed: Bool
    var onRetry: () -> Void
    var onEdit: (ProfileItem) -> Void
    var onAddProfile: () -> Void
    var onSetPin: () -> Void
    var onContinue: () -> Void

    private var note: String { "You can add or edit profiles anytime by tapping your picture on Profile." }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    WizardStepHeading(
                        title: "Who's watching?",
                        subtitle: "Each profile keeps its own history, Home and recommendations. Add a Kids profile with an age limit or PIN if you share this account."
                    )

                    if let profiles {
                        WizardCard {
                            ForEach(Array(profiles.list.enumerated()), id: \.element.id) { idx, profile in
                                if idx > 0 { WizardDivider() }
                                profileRow(profile, in: profiles)
                            }
                        }
                        .padding(.top, VeraSpace.xl)

                        if profiles.canAdd {
                            VeraButton(label: "Add a profile", icon: "plus", wide: true) { onAddProfile() }
                                .padding(.top, VeraSpace.lg)
                        }

                        if !profiles.stremio && !profiles.pinSet {
                            VeraButton(label: "Set a parental PIN", icon: "lock", wide: true) { onSetPin() }
                                .padding(.top, VeraSpace.sm)
                            Text("Optional. Locks adult profiles or keeps Kids profiles from switching out and changing settings.")
                                .veraFont(.small)
                                .foregroundStyle(Dx.muted)
                                .padding(.top, VeraSpace.xs)
                        }
                    } else if failed {
                        ReachFailure(title: "Couldn't load your profiles", text: "Try again in a moment.", retry: onRetry)
                            .padding(.top, VeraSpace.xl)
                    } else {
                        Loading()
                            .padding(.top, VeraSpace.xl)
                    }
                    WizardStepNote(text: note, inPage: true)
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.bottom, VeraSpace.xxl)
                .frame(maxWidth: 680, alignment: .leading)
                .frame(maxWidth: .infinity)
            }

            WizardStepFooter(
                note: note,
                primaryLabel: "Continue",
                onPrimary: onContinue
            )
        }
        .frame(maxWidth: .infinity)
    }

    private func profileRow(_ p: ProfileItem, in data: ProfilesData) -> some View {
        var tags: [String] = []
        if p.id == data.current { tags.append("Active") }
        if p.kids > 0 { tags.append("Kids \(p.kids)+") }
        if p.pinToOpen || p.stremioPin { tags.append("PIN locked") }
        let meta = tags.isEmpty
            ? (data.stremio ? "Tap to edit name, picture, Kids limit or 4-digit PIN" : "Tap to change name, picture, Kids limit or PIN")
            : tags.joined(separator: " · ")

        return Button {
            VeraHaptics.tick()
            onEdit(p)
        } label: {
            HStack(spacing: VeraSpace.md) {
                ProfileAvatarView(
                    name: p.name,
                    colour: p.colour,
                    icon: p.icon,
                    image: p.image,
                    size: 44,
                    radius: 22
                )
                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                    Text(p.name.isEmpty ? "Profile" : p.name)
                        .veraFont(.control)
                        .foregroundStyle(Dx.text)
                        .lineLimit(textSize.isAccessibilitySize ? nil : 1)
                    Text(meta)
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                        .lineLimit(textSize.isAccessibilitySize ? nil : 2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "pencil")
                    .font(.system(size: 15, weight: .medium))
                    .foregroundStyle(Dx.muted)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, VeraSpace.lg)
            .padding(.vertical, VeraSpace.md)
            .frame(minHeight: 64)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.985))
        .accessibilityElement(children: .combine)
        .accessibilityHint("Edit \(p.name.isEmpty ? "Profile" : p.name)")
    }
}

/** Modal sheet for adding a new profile (with optional Kids age rating and parental PIN prompt). */
private struct AddProfileWizardSheet: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase

    var ages: [ProfileAgeOption]
    var initialPin: String?
    var onVerifiedPin: (String) -> Void
    var onAdded: () -> Void

    @State private var name = ""
    @State private var isKids = false
    @State private var kidsAge: Int
    @State private var saving = false
    @State private var problem: String?
    @State private var askPinWhy: String?
    @State private var pinInput = ""
    @State private var pinWrong: String?
    /** It's there, but its age limit isn't yet: trying again only does the rest */
    @State private var createdId: String?
    /** Counts each time the app went to the background: a PIN checked by then isn't kept */
    @State private var pinsForgotten = 0
    @FocusState private var pinFocused: Bool

    init(
        ages: [ProfileAgeOption],
        initialPin: String?,
        onVerifiedPin: @escaping (String) -> Void,
        onAdded: @escaping () -> Void
    ) {
        self.ages = ages
        self.initialPin = initialPin
        self.onVerifiedPin = onVerifiedPin
        self.onAdded = onAdded
        self._kidsAge = State(initialValue: ages.first?.age ?? 7)
    }

    private var trimmedName: String { ProfilePolicy.sanitizedName(name) }

    var body: some View {
        VeraSheet(title: askPinWhy != nil ? "Parental PIN" : "Add a profile", detents: [.medium, .large], done: false) {
            ScrollView {
                if let why = askPinWhy {
                    pinForm(why: why)
                } else {
                    addForm
                }
            }
            .tellsSheetHeight()
            .scrollDismissesKeyboard(.interactively)
        }
        .interactiveDismissDisabled(saving)
        .onDisappear { pinInput = "" }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .background else { return }
            pinInput = ""
            pinsForgotten += 1
        }
        .onChange(of: problem) { _, words in say(words) }
        .onChange(of: pinWrong) { _, words in say(words) }
    }

    private func say(_ words: String?) {
        if let words { UIAccessibility.post(notification: .announcement, argument: words) }
    }

    private var addForm: some View {
        VStack(alignment: .leading, spacing: VeraSpace.lg) {
            VStack(alignment: .leading, spacing: VeraSpace.xs) {
                Text("NAME")
                    .veraFont(.label)
                    .foregroundStyle(Dx.muted)
                    .accessibilityAddTraits(.isHeader)
                TextField("Alex, Kids…", text: Binding(
                    get: { name },
                    set: {
                        name = String($0.prefix(20))
                        problem = nil
                    }
                ))
                .textInputAutocapitalization(.words)
                .autocorrectionDisabled()
                .disabled(saving || createdId != nil)
                .veraField()
                .accessibilityLabel("Profile name")
            }

            Toggle(isOn: $isKids) {
                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                    Text("Kids profile")
                        .veraFont(.control)
                        .foregroundStyle(Dx.text)
                    Text("Only titles rated for their age")
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                }
            }
            .tint(Dx.accent)
            .disabled(saving)

            if isKids && !ages.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: VeraSpace.sm) {
                        ForEach(ages) { option in
                            Chip(text: option.label, on: kidsAge == option.age) {
                                kidsAge = option.age
                            }
                        }
                    }
                }
                .scrollIndicators(.hidden)
            }

            if let problem {
                Text(problem)
                    .veraFont(.small)
                    .foregroundStyle(Dx.danger)
            }

            HStack(spacing: VeraSpace.md) {
                VeraButton(label: "Cancel", wide: true) { dismiss() }
                    .disabled(saving)
                VeraButton(label: saving ? "Adding…" : "Add", kind: .primary, wide: true) {
                    submit(pin: initialPin)
                }
                .disabled(saving || trimmedName.isEmpty)
            }
        }
        .padding(VeraSpace.gutter)
    }

    private func pinForm(why: String) -> some View {
        VStack(alignment: .leading, spacing: VeraSpace.lg) {
            Text(why)
                .veraFont(.small)
                .foregroundStyle(Dx.muted)

            SecureField("PIN", text: Binding(
                get: { pinInput },
                set: { pinInput = ProfilePolicy.sanitizedPin($0, maxDigits: 8) }
            ))
            .keyboardType(.numberPad)
            .textContentType(.oneTimeCode)
            .focused($pinFocused)
            .onAppear { pinFocused = true }
            .veraField()
            .accessibilityLabel("Parental PIN")

            if let pinWrong {
                Text(pinWrong)
                    .veraFont(.small)
                    .foregroundStyle(Dx.danger)
            }

            HStack(spacing: VeraSpace.md) {
                VeraButton(label: "Cancel", wide: true) {
                    pinInput = ""
                    pinWrong = nil
                    askPinWhy = nil
                }
                .disabled(saving)
                VeraButton(label: saving ? "Checking…" : "Continue", kind: .primary, wide: true) {
                    let typed = pinInput
                    pinInput = ""
                    pinWrong = nil
                    submit(pin: typed)
                }
                .disabled(saving || !ProfilePolicy.canSubmitPin(pinInput))
            }
        }
        .padding(VeraSpace.gutter)
    }

    private func submit(pin: String?) {
        guard !saving, !trimmedName.isEmpty else { return }
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        saving = true
        problem = nil
        let submittedName = trimmedName
        let forgotten = pinsForgotten

        Task {
            if let createdId { return await finishAdding(createdId, pin: pin, forgotten, gen, whoTag) }
            let added = await stremio.veraAddViewer(submittedName, pin: pin, expectedGeneration: gen, expectedViewerTag: whoTag)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            guard let added else {
                saving = false
                problem = "Couldn't add the profile right now."
                return
            }
            if added.bool("needPin") {
                saving = false
                pinWrong = nil
                askPinWhy = added.text("why") ?? "Adding a profile needs the parental PIN."
                return
            }
            if added.bool("wrongPin") {
                saving = false
                pinWrong = ProfilePolicy.pinLockoutMessage(from: added) ?? "That isn't the parental PIN."
                askPinWhy = "Adding a profile needs the parental PIN."
                return
            }
            if added.bool("ok") {
                keep(pin, forgotten)
                askPinWhy = nil
                pinWrong = nil
                await finishAdding(added.string("id"), pin: pin, forgotten, gen, whoTag)
            } else {
                saving = false
                problem = added.text("error") ?? "Couldn't add the profile right now."
            }
        }
    }

    /** The age limit of a Kids profile, once it's there */
    private func finishAdding(_ id: String, pin: String?, _ forgotten: Int, _ gen: Int, _ whoTag: String?) async {
        if isKids, !id.isEmpty {
            createdId = id
            let saved = await stremio.veraSaveProfile(id, change: ["kids": kidsAge], pin: pin, expectedGeneration: gen, expectedViewerTag: whoTag)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            if let saved, saved.bool("needPin") || saved.bool("wrongPin") {
                saving = false
                askPinWhy = saved.text("why") ?? "Setting the age limit needs the parental PIN."
                pinWrong = saved.bool("wrongPin") ? (ProfilePolicy.pinLockoutMessage(from: saved) ?? "That isn't the parental PIN.") : nil
                return
            }
            if saved?.bool("ok") != true {
                saving = false
                askPinWhy = nil
                problem = saved?.text("error") ?? "Profile added, but couldn't set the Kids age limit."
                return
            }
            keep(pin, forgotten)
        }
        saving = false
        VeraHaptics.confirm()
        onAdded()
        dismiss()
    }

    private func keep(_ pin: String?, _ forgotten: Int) {
        if let pin, !pin.isEmpty, pinsForgotten == forgotten { onVerifiedPin(pin) }
    }
}

// MARK: - Step 3: Optional Database API Keys (TMDB, TVDB, MDBList)

private struct ApiKeysStep: View {
    /** Nil until the page has answered: no key is said to be missing on a guess */
    var settingsList: [Setting]?
    var failed: Bool
    var onRetry: () -> Void
    var onEditKey: (SetupDbKeyInfo) -> Void
    var onContinue: () -> Void

    private var addedCount: Int {
        SetupRules.dbKeys.filter { info in
            guard let s = settingsList?.first(where: { $0.key == info.key }) else { return false }
            return !s.textValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !s.sharedBy.isEmpty
        }.count
    }

    private var note: String { "You can add or change keys anytime in Settings → AI & API keys." }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    WizardStepHeading(
                        title: "Database API keys",
                        subtitle: "All three are free and optional. Add whichever you want for richer search, artwork and ratings."
                    )

                    if let settingsList {
                        keysCard(settingsList)
                            .padding(.top, VeraSpace.xl)
                    } else if failed {
                        ReachFailure(title: "Couldn't load your keys", text: "Try again in a moment.", retry: onRetry)
                            .padding(.top, VeraSpace.xl)
                    } else {
                        Loading()
                            .padding(.top, VeraSpace.xl)
                    }

                    Text("Keys stay on this device unless you turn on Encrypted API-key sync under Settings → AI & API keys.")
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                        .padding(.top, VeraSpace.md)
                    WizardStepNote(text: note, inPage: true)
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.bottom, VeraSpace.xxl)
                .frame(maxWidth: 680, alignment: .leading)
                .frame(maxWidth: .infinity)
            }

            WizardStepFooter(
                note: note,
                primaryLabel: addedCount > 0 ? "Continue" : "Skip for now",
                onPrimary: onContinue
            )
        }
        .frame(maxWidth: .infinity)
    }

    private func keysCard(_ settings: [Setting]) -> some View {
        WizardCard {
            ForEach(Array(SetupRules.dbKeys.enumerated()), id: \.element.id) { idx, info in
                if idx > 0 { WizardDivider() }
                let s = settings.first { $0.key == info.key }
                let ownValue = s?.textValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                let sharedBy = s?.sharedBy ?? ""
                let hasKey = !ownValue.isEmpty || !sharedBy.isEmpty
                // DESIGN.md: one plain line — Added / Not added / Shared by … · what it's for
                let statusPrefix = !ownValue.isEmpty
                    ? "Added"
                    : (!sharedBy.isEmpty ? "Shared by \(sharedBy)" : "Not added")
                WizardActionRow(
                    icon: hasKey ? "checkmark.circle.fill" : "key",
                    iconTint: hasKey ? Dx.ok : Dx.muted,
                    title: info.name,
                    subtitle: "\(statusPrefix) · \(info.summary)",
                    action: { onEditKey(info) }
                )
            }
        }
    }
}

/** Secret-safe DB API key entry sheet routing writes through `Stremio.saveSettingChecked` (Keychain-backed). */
private struct SetupApiKeySheet: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase

    var info: SetupDbKeyInfo
    var currentValue: String
    var sharedBy: String
    var onSave: @MainActor (String) async -> Bool

    @State private var draft = ""
    @State private var reveal = false
    @State private var saving = false
    @State private var problem: String?

    private var trimmedDraft: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var trimmedCurrent: String { currentValue.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VeraSheet(title: info.name, detents: [.medium, .large], done: false) {
            ScrollView {
                VStack(alignment: .leading, spacing: VeraSpace.lg) {
                    Text(info.summary)
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)

                    if trimmedCurrent.isEmpty && !sharedBy.isEmpty {
                        Text("Using \(sharedBy)'s key. Paste your own to use it instead.")
                            .veraFont(.small)
                            .foregroundStyle(Dx.secondary)
                    }

                    HStack(spacing: VeraSpace.sm) {
                        SecretField(
                            label: info.name,
                            prompt: "Paste your \(info.name) key",
                            text: $draft,
                            shown: reveal && scenePhase == .active
                        )
                        .privacySensitive()
                        .disabled(saving)

                        Button {
                            reveal.toggle()
                        } label: {
                            Image(systemName: reveal ? "eye.slash" : "eye")
                                .font(.system(size: 18))
                                .foregroundStyle(Dx.muted)
                                .frame(width: VeraSize.touch, height: VeraSize.touch)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .disabled(saving)
                        .accessibilityLabel(reveal ? "Hide key" : "Show key")
                    }
                    .veraField()

                    Button {
                        VeraHaptics.tick()
                        openSignup()
                    } label: {
                        HStack(spacing: VeraSpace.xs) {
                            Text(info.signupLabel)
                                .veraFont(.body)
                                .underline()
                                .foregroundStyle(Dx.text)
                            Image(systemName: "arrow.up.right")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(Dx.muted)
                                .accessibilityHidden(true)
                        }
                        .frame(minHeight: VeraSize.touch, alignment: .leading)
                        .contentShape(.rect)
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.98))

                    if let problem {
                        Text(problem)
                            .veraFont(.small)
                            .foregroundStyle(Dx.danger)
                    }

                    VStack(spacing: VeraSpace.sm) {
                        VeraButton(label: saving ? "Saving…" : "Save", kind: .primary, wide: true) {
                            submit(trimmedDraft)
                        }
                        .disabled(saving || trimmedDraft == trimmedCurrent)

                        if !trimmedCurrent.isEmpty {
                            VeraButton(label: "Clear", kind: .destructive, wide: true) {
                                submit("")
                            }
                            .disabled(saving)
                        }

                        VeraButton(label: "Cancel", wide: true) {
                            clearDraft()
                            dismiss()
                        }
                        .disabled(saving)
                    }
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.sm)
                .padding(.bottom, VeraSpace.xxl)
            }
            .tellsSheetHeight()
            .scrollDismissesKeyboard(.interactively)
        }
        .interactiveDismissDisabled(saving)
        .onAppear { draft = currentValue }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { reveal = false }
        }
        .onChange(of: stremio.profileWriteSession) { _, _ in clearDraft() }
        .onDisappear { clearDraft() }
        .onChange(of: problem) { _, words in
            if let words { UIAccessibility.post(notification: .announcement, argument: words) }
        }
    }

    private func clearDraft() {
        reveal = false
        problem = nil
        draft = ""
    }

    private func openSignup() {
        guard let url = URL(string: info.signupUrl) else {
            problem = "No browser found to open \(info.name)."
            return
        }
        UIApplication.shared.open(url) { opened in
            if !opened {
                problem = "No browser found to open \(info.name)."
            }
        }
    }

    private func submit(_ text: String) {
        guard !saving else { return }
        saving = true
        problem = nil
        Task {
            let ok = await onSave(text)
            saving = false
            if ok {
                clearDraft()
                dismiss()
            } else {
                problem = "Couldn't save this key. Try again."
            }
        }
    }
}

// MARK: - Step 4: Customise Lumi

private struct LumiStep: View {
    var appearance: LumiAppearance
    var startScreenStyle: String
    @Binding var activeTab: LumiCustomiseSlot
    var onChange: (LumiAppearance) -> Void
    var onUseFlare: () -> Void
    var onFinish: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: VeraSpace.lg) {
                    HStack(alignment: .top, spacing: VeraSpace.md) {
                        VStack(alignment: .leading, spacing: VeraSpace.xs) {
                            Text("Make Lumi yours")
                                .veraFont(.screen)
                                .foregroundStyle(Dx.ivory)
                                .accessibilityAddTraits(.isHeader)
                            Text("Your companion on launch, empty pages and while streams load.")
                                .veraFont(.body)
                                .foregroundStyle(Dx.muted)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)

                        if !appearance.isDefault {
                            Button {
                                VeraHaptics.tick()
                                onChange(.default)
                            } label: {
                                Text("Reset")
                                    .veraFont(.label)
                                    .foregroundStyle(Dx.muted)
                                    .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch)
                                    .contentShape(.rect)
                            }
                            .buttonStyle(VeraPressStyle(scale: 0.95))
                        }
                    }
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.top, VeraSpace.sm)

                    CustomiseLumiContent(
                        appearance: appearance,
                        startScreenStyle: startScreenStyle,
                        activeTab: $activeTab,
                        stageHeight: 228,
                        embedded: true,
                        onAppearanceChange: onChange,
                        onUseFlare: onUseFlare
                    )
                }
                .padding(.bottom, VeraSpace.lg)
                .frame(maxWidth: 680, alignment: .leading)
                .frame(maxWidth: .infinity)
            }

            WizardStepFooter(
                note: nil,
                primaryLabel: "Finish setup",
                onPrimary: onFinish
            )
        }
        .frame(maxWidth: .infinity)
    }
}

// MARK: - Shared Quiet Wizard Layout Pieces

private struct WizardStepHeading: View {
    var title: String
    var subtitle: String

    var body: some View {
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            Text(title)
                .veraFont(.screen)
                .foregroundStyle(Dx.ivory)
                .accessibilityAddTraits(.isHeader)
            Text(subtitle)
                .veraFont(.body)
                .foregroundStyle(Dx.muted)
        }
        .padding(.top, VeraSpace.sm)
    }
}

private struct WizardCard<Content: View>: View {
    @ViewBuilder var content: () -> Content

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.sheet)
        VStack(alignment: .leading, spacing: 0) {
            content()
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Dx.surface, in: shape)
        .overlay(shape.strokeBorder(Dx.hairline))
    }
}

private struct WizardDivider: View {
    var body: some View {
        Rectangle()
            .fill(Dx.hairline)
            .frame(height: 1)
            .accessibilityHidden(true)
    }
}

private struct WizardSummaryRow: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var icon: String
    var title: String
    var value: String

    var body: some View {
        HStack(spacing: VeraSpace.md) {
            Image(systemName: icon)
                .font(.system(size: 18, weight: .regular))
                .foregroundStyle(Dx.muted)
                .frame(width: 24, height: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text(title)
                    .veraFont(.control)
                    .foregroundStyle(Dx.text)
                Text(value)
                    .veraFont(.small)
                    .foregroundStyle(Dx.muted)
                    .lineLimit(textSize.isAccessibilitySize ? nil : 2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, VeraSpace.lg)
        .padding(.vertical, VeraSpace.md + VeraSpace.xs)
        .accessibilityElement(children: .combine)
    }
}

private struct WizardActionRow: View {
    var icon: String
    var iconTint: Color = Dx.muted
    var title: String
    var subtitle: String
    var action: () -> Void

    var body: some View {
        Button {
            VeraHaptics.tick()
            action()
        } label: {
            HStack(spacing: VeraSpace.md) {
                Image(systemName: icon)
                    .font(.system(size: 20, weight: .regular))
                    .foregroundStyle(iconTint)
                    .frame(width: 24, height: 24)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                    Text(title)
                        .veraFont(.control)
                        .foregroundStyle(Dx.text)
                    Text(subtitle)
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Dx.quiet)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, VeraSpace.lg)
            .padding(.vertical, VeraSpace.md)
            .frame(minHeight: 64)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.985))
        .accessibilityElement(children: .combine)
    }
}

/** A step's hint: over its button, or at the end of the page ([inPage]) with the largest text, where it would fill half
    the screen and still be cut off */
private struct WizardStepNote: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var text: String?
    var inPage: Bool

    var body: some View {
        if let text, !text.isEmpty, textSize.isAccessibilitySize == inPage {
            Text(text)
                .veraFont(.small)
                .foregroundStyle(Dx.muted)
                .padding(.top, inPage ? VeraSpace.lg : 0)
        }
    }
}

private struct WizardStepFooter: View {
    var note: String?
    var primaryLabel: String
    var onPrimary: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            WizardStepNote(text: note, inPage: false)
            VeraButton(label: primaryLabel, kind: .primary, wide: true) { onPrimary() }
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.sm)
        .padding(.bottom, VeraSpace.lg)
        .frame(maxWidth: 680)
    }
}
