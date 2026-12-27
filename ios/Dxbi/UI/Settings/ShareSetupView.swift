import SwiftUI
import UIKit

/**
 * Share your setup (v2): end-to-end encrypted 8-character code with explicit owner approval,
 * 6-digit security code verification (SAS), monotonic keep-up-to-date, member Disconnect,
 * and zero API-key sharing (matching Android's VeraShare.kt).
 */
struct ShareSetupView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss

    private enum FlowKind: String { case makeCode, useCode }

    private struct FlowTarget: Identifiable {
        var kind: FlowKind
        var generation: Int
        var viewerTag: String?
        var id: String { "\(generation):\(viewerTag ?? ""):\(kind.rawValue)" }

        @MainActor
        func isCurrent(in stremio: Stremio) -> Bool {
            stremio.sameProfileSession(generation, viewerTag: viewerTag)
        }
    }

    private struct SheetItem: Identifiable {
        var json: JSON
        var generation: Int
        var viewerTag: String?
        var id: String { "\(generation):\(viewerTag ?? ""):\(json.string("id"))\(json.string("owner"))" }

        @MainActor
        func isCurrent(in stremio: Stremio) -> Bool {
            stremio.sameProfileSession(generation, viewerTag: viewerTag)
        }
    }

    @State private var state: JSON?
    @State private var problem: String?
    @State private var loading = true
    @State private var approvingPending = false
    @State private var optionTries = ShareOptionTries()
    @State private var flow: FlowTarget?
    @State private var selectedPerson: SheetItem?
    @State private var selectedIncoming: SheetItem?
    @State private var stopTarget: SheetItem?
    @State private var asks = 0

    private var needsGate: Bool {
        stremio.viewer == nil || (stremio.viewer?.kids == true && !stremio.profilesLane.kidsUnlocked)
    }

    private var sessionKey: String {
        "\(stremio.profilesLane.generation):\(stremio.veraTag(stremio.viewer) ?? ""):\(stremio.veraSignOutSeq)"
    }

    var body: some View {
        Group {
            if needsGate {
                KidsPinGateView(
                    reason: "Share your setup needs the parental PIN.",
                    onUnlocked: { asks += 1 },
                    onCancel: { dismiss() }
                )
            } else {
                hubBody
            }
        }
        .navigationTitle("Share your setup")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: "\(sessionKey):\(asks)") {
            guard !needsGate else { return }
            await loadState()
        }
        .onChange(of: stremio.profileWriteSession) { _, _ in resetForSession() }
        .onChange(of: needsGate) { _, gated in if gated { resetForSession() } }
        .fullScreenCover(item: $flow, onDismiss: { asks += 1 }) { target in
            if !needsGate, target.isCurrent(in: stremio) {
                switch target.kind {
                case .makeCode:
                    ShareCodeView(generation: target.generation, viewerTag: target.viewerTag) {
                        flow = nil
                    }
                    .environment(stremio)
                case .useCode:
                    ShareEnterView(generation: target.generation, viewerTag: target.viewerTag) {
                        flow = nil
                    } onFinished: {
                        flow = nil
                        dismiss()
                    }
                    .environment(stremio)
                }
            }
        }
        .sheet(item: $selectedPerson) { item in
            if !needsGate, item.isCurrent(in: stremio), let state {
                SharePersonSheet(
                    person: item.json,
                    state: state,
                    generation: item.generation,
                    viewerTag: item.viewerTag,
                    onUpdated: { asks += 1 },
                    onRequestStop: {
                        selectedPerson = nil
                        stopTarget = item
                    }
                )
                .environment(stremio)
            }
        }
        .sheet(item: $selectedIncoming) { item in
            if !needsGate, item.isCurrent(in: stremio) {
                ShareIncomingSheet(
                    incoming: item.json,
                    generation: item.generation,
                    viewerTag: item.viewerTag,
                    onUpdated: { asks += 1 }
                )
                .environment(stremio)
            }
        }
        .alert(
            "Stop sharing with \(stopTarget?.json.string("name") ?? "them")?",
            isPresented: Binding(get: { stopTarget != nil }, set: { if !$0 { stopTarget = nil } })
        ) {
            Button("Stop sharing", role: .destructive) {
                guard let target = stopTarget else { return }
                stopTarget = nil
                stopSharing(target)
            }
            Button("Cancel", role: .cancel) { stopTarget = nil }
        } message: {
            let who = stopTarget?.json.string("name") ?? "them"
            Text("Your addons come off \(who)'s account the next time their Vera opens. Until then they still stream through your addons.")
        }
    }

    private var hubBody: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text("They sign in to their own Stremio account in Vera, type your code, and wait for your approval. Your setup is encrypted end-to-end.")
                    .veraFont(.small)
                    .foregroundStyle(Dx.muted)
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.top, VeraSpace.md)

                if let state {
                    loadedHub(state)
                } else if let problem {
                    ReachFailure(title: "Couldn't load Share your setup", text: problem) {
                        self.problem = nil
                        asks += 1
                    }
                } else {
                    Loading(text: "Loading…")
                }
            }
            .frame(maxWidth: 680, alignment: .leading)
            .frame(maxWidth: .infinity)
            .padding(.bottom, VeraSpace.xxxl)
        }
        .screenBackground()
    }

    @ViewBuilder
    private func loadedHub(_ s: JSON) -> some View {
        if let pending = s.object("pending") {
            pendingApprovalCard(pending)
        }

        if let claim = s.object("pendingClaim") {
            let ownerName = claim.string("name").isEmpty ? "Someone" : claim.string("name")
            let claimCode = ShareParts.shown(claim.string("code"))
            let claimSas = claim.string("sas")
            SettingsGroupHeading(title: "Waiting on \(ownerName)")
            ShareInfoNote(
                text: "Code \(claimCode)\(claimSas.isEmpty ? "" : " · Security code: \(claimSas)"). Tap Use a code and re-enter it to finish once they approve.",
                symbol: "clock"
            )
        }

        let options = s.object("options") ?? [:]
        let addonCount = s.int("addons")
        let hasHome = s.bool("hasHome")

        SettingsGroupHeading(title: "What they get", first: s.object("pending") == nil && s.object("pendingClaim") == nil)
        ShareSwitchRow(
            title: "Addons",
            note: addonCount == 1 ? "Your one HTTPS addon" : "All \(addonCount) HTTPS addons, in your order",
            isOn: true,
            enabled: true,
            onChange: nil
        )
        SettingsHairline()
        ShareSwitchRow(
            title: "Home",
            note: hasHome ? "Home's rows, in your order" : "You haven't arranged Home's rows",
            isOn: options.bool("home"),
            enabled: hasHome,
            onChange: { setOption("home", on: $0) }
        )
        SettingsHairline()
        ShareSwitchRow(
            title: "Settings",
            note: "What Home shows, streams, skipping and episodes",
            isOn: options.bool("settings"),
            onChange: { setOption("settings", on: $0) }
        )
        SettingsHairline()
        ShareSwitchRow(
            title: "Keep them up to date",
            note: "Your later changes reach them when their Vera opens",
            isOn: options.bool("keep"),
            onChange: { setOption("keep", on: $0) }
        )

        if let problem {
            Text(problem)
                .veraFont(.small)
                .foregroundStyle(Dx.danger)
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.sm)
        }

        ShareInfoNote(
            text: "API keys are never shared — sync your own devices privately with Encrypted API-key sync in Settings. Addon URLs may contain embedded debrid tokens or keys — only approve people you trust, or self-host your own sync server."
        )

        VeraButton(label: "Make a code", icon: "qrcode", kind: .primary, wide: true) {
            openFlow(.makeCode)
        }
        .disabled(approvingPending)
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.lg)

        let links = s.objects("links")
        if !links.isEmpty {
            SettingsGroupHeading(title: "Sharing with")
            ForEach(Array(links.enumerated()), id: \.offset) { idx, link in
                if idx > 0 { SettingsHairline(leading: 76) }
                let keep = link.bool("keep")
                let canPushHere = (link["canPushHere"] as? NSNumber)?.boolValue ?? true
                let day = ShareParts.day(link.double("since"))
                let elsewhere = keep && !canPushHere ? " · updates push from pairing device" : ""
                let note = keep ? "Kept up to date · since \(day)\(elsewhere)" : "Copied once · \(day)"
                SharePersonRow(name: link.string("name"), note: note) {
                    selectedPerson = SheetItem(
                        json: link,
                        generation: stremio.profilesLane.generation,
                        viewerTag: stremio.veraTag(stremio.viewer)
                    )
                }
            }
        }

        let fromList = s.objects("from")
        if !fromList.isEmpty {
            SettingsGroupHeading(title: "Your setup comes from")
            ForEach(Array(fromList.enumerated()), id: \.offset) { idx, item in
                if idx > 0 { SettingsHairline(leading: 76) }
                let keep = item.bool("keep")
                let canUpdateHere = (item["canUpdateHere"] as? NSNumber)?.boolValue ?? true
                let fromNote: String = if !keep {
                    "You have a copy of their setup"
                } else if !canUpdateHere {
                    "Updates apply from the device that accepted this code"
                } else {
                    "Their changes reach you when Vera opens"
                }
                SharePersonRow(name: item.string("name"), note: fromNote) {
                    selectedIncoming = SheetItem(
                        json: item,
                        generation: stremio.profilesLane.generation,
                        viewerTag: stremio.veraTag(stremio.viewer)
                    )
                }
            }
        }

        SettingsGroupHeading(title: "Got someone's code?")
        Button {
            VeraHaptics.tick()
            openFlow(.useCode)
        } label: {
            HStack(spacing: VeraSpace.lg) {
                Image(systemName: "qrcode.viewfinder")
                    .font(.system(size: 20, weight: .regular))
                    .foregroundStyle(Dx.muted)
                    .frame(width: 24, height: 24)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                    Text("Use a code")
                        .veraFont(.control)
                        .foregroundStyle(Dx.text)
                    Text("Get someone's addons, and their Home and settings if they share them")
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Dx.quiet)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.md)
            .frame(minHeight: 60)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.982))
        .accessibilityElement(children: .combine)
    }

    private func pendingApprovalCard(_ pending: JSON) -> some View {
        let pm = pending.object("member")
        let email = pm?.string("email") ?? ""
        let name = pm?.string("name") ?? ""
        let headline: String = if !email.isEmpty && !name.isEmpty && email != name {
            "\(email) (\(name))"
        } else if !email.isEmpty {
            email
        } else if !name.isEmpty {
            name
        } else {
            "Someone"
        }
        let sas = pending.string("sas")
        let code = pending.string("code")
        let pub = pm?.string("pub") ?? ""

        return VStack(alignment: .leading, spacing: 0) {
            SettingsGroupHeading(title: "Waiting for your approval", first: true)
            VStack(alignment: .leading, spacing: VeraSpace.md) {
                Text("\(headline) wants to use your code")
                    .veraFont(.control)
                    .foregroundStyle(Dx.text)
                if !sas.isEmpty {
                    Text("Security code: \(sas) · make sure their screen shows the same 6 digits")
                        .veraFont(.small)
                        .foregroundStyle(Dx.secondary)
                }
                VeraButton(label: approvingPending ? "Approving…" : "Approve", kind: .primary, wide: true) {
                    approvePending(code: code, pub: pub)
                }
                .disabled(approvingPending)
                VeraButton(label: "Deny", kind: .destructive, wide: true) {
                    denyPending(code: code)
                }
                .disabled(approvingPending)
            }
            .padding(VeraSpace.lg)
            .background(Dx.surface, in: RoundedRectangle(cornerRadius: VeraRadius.control))
            .overlay(RoundedRectangle(cornerRadius: VeraRadius.control).strokeBorder(Dx.hairline))
            .padding(.horizontal, VeraSpace.gutter)
        }
    }

    private func resetForSession() {
        flow = nil
        selectedPerson = nil
        selectedIncoming = nil
        stopTarget = nil
        state = nil
        problem = nil
        loading = true
        approvingPending = false
        optionTries.reset()
    }

    private func openFlow(_ kind: FlowKind) {
        guard !needsGate else { return }
        flow = FlowTarget(
            kind: kind,
            generation: stremio.profilesLane.generation,
            viewerTag: stremio.veraTag(stremio.viewer)
        )
    }

    private func loadState() async {
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        loading = true
        let got = await stremio.veraShare("State")
        // (cancelled: it's being read again, and that answer is the newer one)
        guard !Task.isCancelled, stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        loading = false
        guard let got else {
            problem = "Vera isn't ready yet. Try again in a moment."
            return
        }
        if !got.bool("signedIn") {
            state = nil
            problem = "Sign in to Stremio to share your setup."
        } else if let err = got.text("error") {
            problem = err
        } else {
            state = got
            problem = nil
            stremio.profilesLane.shareNote = ShareParts.note(from: got)
        }
    }

    private func setOption(_ key: String, on: Bool) {
        let session = stremio.profileWriteSession
        guard !needsGate, stremio.canWriteProfile(for: session), var current = state else { return }
        var opts = current.object("options") ?? [:]
        let tryId = optionTries.begin(key, shown: opts.bool(key))
        opts[key] = on
        current["options"] = opts
        state = current
        problem = nil
        Task {
            let result: JSON?
            if !needsGate, stremio.canWriteProfile(for: session) {
                result = await stremio.veraShare("Options", [key: on] as JSON)
            } else {
                result = nil
            }
            guard stremio.profileWriteSession == session else { return }
            let err: String? = if result == nil {
                "Vera couldn't confirm the new sharing options yet."
            } else {
                result?.text("error")
            }
            if let err { problem = err }
            guard let finalValue = optionTries.end(key, id: tryId, saved: err == nil ? on : nil) else { return }
            if var latest = state {
                var latestOpts = latest.object("options") ?? [:]
                latestOpts[key] = finalValue
                latest["options"] = latestOpts
                state = latest
            }
        }
    }

    private func approvePending(code: String, pub: String) {
        guard !approvingPending else { return }
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        approvingPending = true
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let r = await stremio.veraShare("Approve", code, pub)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            approvingPending = false
            if r == nil || r?.text("error") != nil {
                stremio.show(r?.text("error") ?? "Couldn't approve. Try again.")
            }
            asks += 1
        }
    }

    private func denyPending(code: String) {
        guard !approvingPending else { return }
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        approvingPending = true
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let r = await stremio.veraShare("Deny", code)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            approvingPending = false
            if r == nil || r?.text("error") != nil {
                stremio.show(r?.text("error") ?? "Couldn't decline. Try again.")
            }
            asks += 1
        }
    }

    private func stopSharing(_ target: SheetItem) {
        let gen = target.generation
        let whoTag = target.viewerTag
        guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
        let linkId = target.json.string("id")
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let r = await stremio.veraShare("Stop", linkId)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            if r == nil || r?.text("error") != nil {
                stremio.show(r?.text("error") ?? "Couldn't stop sharing. Try again.")
            }
            asks += 1
        }
    }
}

// MARK: - Outgoing person management sheet (monotonic Keep toggle + Stop sharing)

private struct SharePersonSheet: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss

    var person: JSON
    var state: JSON
    var generation: Int
    var viewerTag: String?
    var onUpdated: () -> Void
    var onRequestStop: () -> Void

    @State private var keep = false
    @State private var savingKeep = false

    private var name: String { person.string("name").isEmpty ? "Someone" : person.string("name") }
    private var email: String { person.string("email") }

    private var getsText: String {
        let opts = state.object("options") ?? [:]
        return ShareParts.what(home: opts.bool("home") && state.bool("hasHome"), settings: opts.bool("settings"))
    }

    private var latestLine: String {
        let pulled = person.double("pulled")
        if person.bool("latest") {
            return "Has your latest" + (pulled > 0 ? " · \(ShareParts.ago(pulled))" : "")
        }
        if pulled > 0 { return "Last opened Vera \(ShareParts.ago(pulled))" }
        return "Hasn't opened Vera since"
    }

    var body: some View {
        VeraSheet(title: name, detents: [.medium, .large]) {
            ScrollView {
                VStack(alignment: .leading, spacing: VeraSpace.lg) {
                    Text("\(email.isEmpty ? "" : "\(email) · ")since \(ShareParts.day(person.double("since")))\nGets your \(getsText).")
                        .veraFont(.body)
                        .foregroundStyle(Dx.secondary)
                        .padding(.horizontal, VeraSpace.gutter)

                    // Monotonic keep toggle: can only be turned OFF (Share v2 invariant)
                    ShareSwitchRow(
                        title: "Keep \(name) up to date",
                        note: keep ? latestLine : "Off · share a new code to turn updates back on",
                        isOn: keep,
                        enabled: keep && !savingKeep,
                        onChange: keep ? { _ in turnKeepOff() } : nil
                    )

                    VeraButton(label: "Stop sharing", kind: .destructive, wide: true) {
                        onRequestStop()
                    }
                    .padding(.horizontal, VeraSpace.gutter)
                }
                .padding(.top, VeraSpace.sm)
                .padding(.bottom, VeraSpace.xxl)
            }
            .tellsSheetHeight()
        }
        .onAppear { keep = person.bool("keep") }
        .onChange(of: stremio.profilesLane.generation) { _, _ in dismiss() }
    }

    private func turnKeepOff() {
        guard keep, !savingKeep, stremio.sameProfileSession(generation, viewerTag: viewerTag) else { return }
        let gen = generation
        let whoTag = viewerTag
        keep = false
        savingKeep = true
        let linkId = person.string("id")
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let r = await stremio.veraShare("Keep", linkId, false)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            savingKeep = false
            if r == nil || r?.text("error") != nil {
                keep = true
                stremio.show(r?.text("error") ?? "Couldn't turn off updates. Try again.")
            } else {
                onUpdated()
            }
        }
    }
}

// MARK: - Incoming setup sheet (turn off automatic updates / Disconnect)

private struct ShareIncomingSheet: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss

    var incoming: JSON
    var generation: Int
    var viewerTag: String?
    var onUpdated: () -> Void

    @State private var busy = false

    private var name: String { incoming.string("name").isEmpty ? "Someone" : incoming.string("name") }
    private var ownerId: String { incoming.string("owner") }
    private var keepOn: Bool { incoming.bool("keep") }

    var body: some View {
        VeraSheet(title: "\(name)'s setup", detents: [.medium, .large]) {
            ScrollView {
                VStack(alignment: .leading, spacing: VeraSpace.md) {
                    Text(
                        keepOn
                            ? "You receive automatic updates from \(name) when Vera opens. You can stop updates or disconnect completely."
                            : "You have a copy of \(name)'s setup. Disconnect to remove the link and optionally remove their addons."
                    )
                    .veraFont(.body)
                    .foregroundStyle(Dx.secondary)

                    if keepOn {
                        VeraButton(label: "Turn off automatic updates", wide: true) {
                            runAction("IncomingKeepOff", args: [ownerId], refreshAfter: false, fallbackError: "Couldn't stop updates. Try again.")
                        }
                        .disabled(busy)
                    }

                    VeraButton(label: "Disconnect (keep addons)", wide: true) {
                        runAction("Disconnect", args: [ownerId, false], refreshAfter: false, fallbackError: "Couldn't disconnect. Try again.")
                    }
                    .disabled(busy)

                    VeraButton(label: "Disconnect & remove addons", kind: .destructive, wide: true) {
                        runAction("Disconnect", args: [ownerId, true], refreshAfter: true, fallbackError: "Couldn't disconnect. Try again.")
                    }
                    .disabled(busy)
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.sm)
                .padding(.bottom, VeraSpace.xxl)
            }
            .tellsSheetHeight()
        }
        .interactiveDismissDisabled(busy)
        .onChange(of: stremio.profilesLane.generation) { _, _ in dismiss() }
    }

    private func runAction(_ method: String, args: [Any], refreshAfter: Bool, fallbackError: String) {
        guard !busy, stremio.sameProfileSession(generation, viewerTag: viewerTag) else { return }
        let gen = generation
        let whoTag = viewerTag
        busy = true
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let r: JSON?
            if args.count == 2 {
                r = await stremio.veraShare(method, args[0], args[1])
            } else {
                r = await stremio.veraShare(method, args[0])
            }
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            busy = false
            if r == nil || r?.text("error") != nil {
                stremio.show(r?.text("error") ?? fallbackError)
            } else if refreshAfter {
                await stremio.veraAfterShare()
            }
            onUpdated()
            dismiss()
        }
    }
}

// MARK: - Make a code (QR, 15-minute countdown, SAS approval)

private struct ShareCodeView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.scenePhase) private var scenePhase

    var generation: Int
    var viewerTag: String?
    var onClose: () -> Void

    private enum Stage: String { case making, waiting, claimed, approved, denied, ended, failed }

    @State private var attempt = 0
    @State private var code: String?
    @State private var qrCGImage: CGImage?
    @State private var stage = Stage.making
    @State private var problem = ""
    @State private var member: JSON?
    @State private var sas = ""
    @State private var expiresMs: Double = 0
    @State private var skewMs: Double = 0
    @State private var leftMs: Double = 15 * 60_000
    @State private var busyAction = false

    private var onScreen: ShareCodeOnScreen { ShareCodeOnScreen(attempt: attempt, code: code) }

    private var memberHeadline: String {
        let email = member?.string("email") ?? ""
        let name = member?.string("name") ?? ""
        if !email.isEmpty && !name.isEmpty && email != name { return "\(email) (\(name))" }
        if !email.isEmpty { return email }
        if !name.isEmpty { return name }
        return "They"
    }

    private var introText: String {
        switch stage {
        case .claimed:
            return "\(memberHeadline) wants to use your code. Confirm their email and the 6-digit security code before approving."
        case .approved:
            return "Approved \(memberHeadline). Your setup was encrypted end-to-end."
        case .denied:
            return "You declined the share request. Make a new code when ready."
        case .ended:
            return "Nobody used it in 15 minutes. Make a new one when they're ready."
        case .failed:
            return problem
        case .making, .waiting:
            return "On their phone: Profile, then Share your setup, then Use a code. You'll approve them before anything is sent."
        }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                ScrollView {
                    VStack(alignment: .leading, spacing: VeraSpace.lg) {
                        Text(introText)
                            .veraFont(.small)
                            .foregroundStyle(Dx.muted)
                            .padding(.horizontal, VeraSpace.gutter)
                            .padding(.top, VeraSpace.md)

                        codeCard
                            .padding(.horizontal, VeraSpace.gutter)

                        if let member {
                            let email = member.string("email")
                            let name = member.string("name")
                            let display = email.isEmpty ? (name.isEmpty ? "Someone" : name) : email
                            let noteParts = [(!name.isEmpty && name != email) ? name : nil, "just now"].compactMap { $0 }
                            SettingsGroupHeading(title: stage == .claimed ? "Request from" : "Approved")
                            SharePersonRow(name: display, note: noteParts.joined(separator: " · "))
                            if stage == .claimed && !sas.isEmpty {
                                ShareInfoNote(
                                    text: "Security code: \(sas) — make sure their screen shows the same 6 digits before approving.",
                                    symbol: "lock"
                                )
                            }
                        }
                    }
                    .frame(maxWidth: 680, alignment: .leading)
                    .frame(maxWidth: .infinity)
                    .padding(.bottom, VeraSpace.xxl)
                }

                footer
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.top, VeraSpace.md)
                    .padding(.bottom, VeraSpace.xl)
                    .frame(maxWidth: 680)
            }
            .frame(maxWidth: .infinity)
            .screenBackground()
            .navigationTitle("Your code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Close") { onClose() }
                        .disabled(busyAction)
                }
            }
        }
        .task(id: attempt) { await makeCode() }
        .task(id: "\(code ?? ""):\(stage.rawValue):\(scenePhase == .active)") {
            guard scenePhase == .active, stage == .waiting || stage == .claimed else { return }
            while !Task.isCancelled && stremio.sameProfileSession(generation, viewerTag: viewerTag) {
                let nowServer = Date().timeIntervalSince1970 * 1000 + skewMs
                leftMs = max(0, expiresMs - nowServer)
                // (an Approve or Deny on its way still says how this code ended)
                if leftMs <= 0, !busyAction {
                    stage = .ended
                    break
                }
                try? await Task.sleep(for: .seconds(1))
            }
        }
        .task(id: "poll:\(code ?? ""):\(stage.rawValue):\(scenePhase == .active)") {
            guard scenePhase == .active, stage == .waiting, let activeCode = code else { return }
            while !Task.isCancelled && stage == .waiting && stremio.sameProfileSession(generation, viewerTag: viewerTag) {
                try? await Task.sleep(for: .milliseconds(2500))
                guard !Task.isCancelled && stage == .waiting && stremio.sameProfileSession(generation, viewerTag: viewerTag) else { break }
                let asked = onScreen
                guard let r = await stremio.veraShare("CodeState", activeCode) else { continue }
                guard !Task.isCancelled, stremio.sameProfileSession(generation, viewerTag: viewerTag),
                      ShareParts.mayApply(askedFor: asked, now: onScreen, waiting: stage == .waiting, acting: busyAction) else { continue }
                switch r.string("state") {
                case "claimed":
                    member = r.object("member")
                    sas = r.string("sas")
                    stage = .claimed
                case "approved":
                    member = r.object("member")
                    stage = .approved
                case "denied":
                    stage = .denied
                case "ended":
                    stage = .ended
                default:
                    break
                }
            }
        }
        .onChange(of: stremio.profilesLane.generation) { _, _ in onClose() }
    }

    private var codeCard: some View {
        let live = stage == .waiting || stage == .claimed
        return VStack(spacing: VeraSpace.lg) {
            if let code {
                Text(ShareParts.shown(code))
                    .veraFont(.hero)
                    .monospaced()
                    .lineLimit(1)
                    .minimumScaleFactor(0.4)
                    .foregroundStyle(Dx.text)
                    .strikethrough(!live)
                    .opacity(live ? 1 : 0.35)
                    .accessibilityLabel("Code " + code.map(String.init).joined(separator: " "))

                if stage == .waiting || stage == .ended {
                    if let qr = qrCGImage {
                        Image(decorative: qr, scale: 1)
                            .interpolation(.none)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 156, height: 156)
                            .padding(VeraSpace.md)
                            .background(Dx.ivory, in: RoundedRectangle(cornerRadius: VeraRadius.control))
                            .opacity(stage == .ended ? 0.15 : 1)
                    }

                    let secs = Int(leftMs / 1000)
                    let clock = String(format: "%d:%02d", secs / 60, secs % 60)
                    HStack(spacing: VeraSpace.sm) {
                        Image(systemName: "clock")
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(Dx.muted)
                            .accessibilityHidden(true)
                        Text(stage == .ended ? "This code ran out" : "Ends in \(clock)")
                            .veraFont(.control)
                            .monospacedDigit()
                            .foregroundStyle(Dx.text)
                    }
                }

                if stage == .waiting {
                    HStack(spacing: VeraSpace.sm) {
                        ProgressView().tint(Dx.accent)
                        Text("Waiting for them")
                            .veraFont(.small)
                            .foregroundStyle(Dx.muted)
                    }
                }
            } else if stage == .making {
                Loading(text: "Making a code…")
            } else {
                Text("No code")
                    .veraFont(.sheet)
                    .foregroundStyle(Dx.quiet)
                    .padding(.vertical, VeraSpace.lg)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, VeraSpace.lg)
        .padding(.vertical, VeraSpace.xxl)
        .background(Dx.surface, in: RoundedRectangle(cornerRadius: VeraRadius.control))
        .overlay(RoundedRectangle(cornerRadius: VeraRadius.control).strokeBorder(Dx.hairline))
    }

    @ViewBuilder
    private var footer: some View {
        VStack(spacing: VeraSpace.sm) {
            switch stage {
            case .claimed:
                VeraButton(label: busyAction ? "Approving…" : "Approve", kind: .primary, wide: true) {
                    approveNow()
                }
                .disabled(busyAction)
                VeraButton(label: "Deny", kind: .destructive, wide: true) {
                    denyNow()
                }
                .disabled(busyAction)
            case .approved:
                VeraButton(label: "Done", kind: .primary, wide: true) { onClose() }
            case .denied, .ended, .failed:
                VeraButton(label: "Make a new code", kind: .primary, wide: true) { attempt += 1 }
                    .disabled(busyAction)
            case .making, .waiting:
                if let code {
                    let message = "My Vera code: \(ShareParts.shown(code))\nIn Vera: Profile, Share your setup, Use a code. Works once for 15 minutes (requires my approval)."
                    ShareLink(item: message) {
                        Label("Send the code", systemImage: "square.and.arrow.up")
                    }
                    .buttonStyle(VeraButtonStyle(kind: .primary, wide: true))
                } else {
                    VeraButton(label: "Send the code", icon: "square.and.arrow.up", kind: .primary, wide: true) {}
                        .disabled(true)
                }
                if stage == .waiting {
                    VeraButton(label: "Cancel code", wide: true) {
                        cancelCode()
                    }
                    .disabled(busyAction)
                }
            }
        }
    }

    private func makeCode() async {
        guard stremio.sameProfileSession(generation, viewerTag: viewerTag) else { return }
        stage = .making
        code = nil
        qrCGImage = nil
        member = nil
        sas = ""
        problem = ""
        busyAction = false
        let r = await stremio.veraShare("Code")
        guard !Task.isCancelled, stremio.sameProfileSession(generation, viewerTag: viewerTag) else { return }
        let made = r?.string("code") ?? ""
        guard let r, made.count == 8 else {
            problem = r?.text("error") ?? "Couldn't make a code. Try again."
            stage = .failed
            return
        }
        let serverNow = r.double("now")
        let localNow = Date().timeIntervalSince1970 * 1000
        skewMs = serverNow > 0 ? serverNow - localNow : 0
        let rawExpires = r.double("expires")
        expiresMs = rawExpires > 0 ? rawExpires : (localNow + skewMs + 15 * 60_000)
        leftMs = max(0, expiresMs - (localNow + skewMs))
        code = made
        qrCGImage = ShareParts.qrImage(for: "vera-share:\(made)")
        stage = .waiting
    }

    private func approveNow() {
        guard let code, !busyAction else { return }
        let gen = generation
        let whoTag = viewerTag
        let asked = onScreen
        busyAction = true
        let pub = member?.string("pub") ?? ""
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let r = await stremio.veraShare("Approve", code, pub)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag), asked == onScreen else { return }
            busyAction = false
            if r?.bool("ok") == true {
                stage = .approved
            } else {
                stremio.show(r?.text("error") ?? "Couldn't approve. Try again.")
            }
        }
    }

    private func denyNow() {
        guard let code, !busyAction else { return }
        let gen = generation
        let whoTag = viewerTag
        let asked = onScreen
        busyAction = true
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let r = await stremio.veraShare("Deny", code)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag), asked == onScreen else { return }
            busyAction = false
            if r?.bool("ok") == true {
                stage = .denied
            } else {
                stremio.show(r?.text("error") ?? "Couldn't decline. Try again.")
            }
        }
    }

    private func cancelCode() {
        guard let code, !busyAction else { return }
        let gen = generation
        let whoTag = viewerTag
        let asked = onScreen
        busyAction = true
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let r = await stremio.veraShare("Cancel", code)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag), asked == onScreen else { return }
            busyAction = false
            if r?.bool("ok") == true {
                onClose()
            } else {
                stremio.show(r?.text("error") ?? "Vera couldn't confirm the cancellation. Try again.")
            }
        }
    }
}

// MARK: - Use a code -> Preview -> Setting you up

private struct ShareEnterView: View {
    @Environment(Stremio.self) private var stremio

    var generation: Int
    var viewerTag: String?
    var onClose: () -> Void
    var onFinished: () -> Void

    @State private var rawInput = ""
    @State private var problem: String?
    @State private var busy = false
    @State private var preview: JSON?
    @State private var working = false
    @FocusState private var focused: Bool

    private var cleanCode: String { ShareParts.code(rawInput) }

    var body: some View {
        NavigationStack {
            Group {
                if working, let preview {
                    ShareSettingUpView(
                        preview: preview,
                        generation: generation,
                        viewerTag: viewerTag,
                        onHome: onFinished,
                        onClose: {
                            working = false
                            self.preview = nil
                            onClose()
                        }
                    )
                } else if let preview {
                    SharePreviewView(
                        preview: preview,
                        onBack: { self.preview = nil },
                        onRequest: { working = true },
                        onNotNow: onClose
                    )
                } else {
                    enterBody
                }
            }
        }
        .onChange(of: stremio.profilesLane.generation) { _, _ in onClose() }
    }

    private var enterBody: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: VeraSpace.md) {
                    Text("Ask them for the code under Share your setup on their phone.")
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)

                    VStack(alignment: .leading, spacing: VeraSpace.xs) {
                        Text("Code")
                            .veraFont(.label)
                            .foregroundStyle(Dx.muted)
                        TextField("K7P4 QX9M", text: $rawInput)
                            .veraFont(.editorial)
                            .monospaced()
                            .textInputAutocapitalization(.characters)
                            .autocorrectionDisabled()
                            .submitLabel(.go)
                            .focused($focused)
                            .onChange(of: rawInput) { _, _ in problem = nil }
                            .onSubmit { lookUp(cleanCode) }
                            .veraField()
                        let helperText: String = if let problem {
                            problem
                        } else if cleanCode.count == 8 {
                            "Code \(ShareParts.shown(cleanCode)) · ready"
                        } else {
                            "8 letters and numbers"
                        }
                        Text(helperText)
                            .veraFont(.small)
                            .foregroundStyle(problem != nil ? Dx.danger : Dx.muted)
                    }

                    VeraButton(label: "Paste code", icon: "doc.on.clipboard", wide: true) {
                        if let pasted = UIPasteboard.general.string {
                            let parsed = ShareParts.code(pasted)
                            if parsed.count == 8 {
                                rawInput = ShareParts.shown(parsed)
                                problem = nil
                                lookUp(parsed)
                            } else if !parsed.isEmpty {
                                rawInput = ShareParts.shown(parsed)
                                problem = "A Vera code has 8 letters and numbers."
                            } else {
                                problem = "Nothing in the clipboard looks like a Vera code."
                            }
                        } else {
                            problem = "Clipboard is empty."
                        }
                    }
                    .disabled(busy)

                    let email = ShareParts.mask(stremio.account?.email)
                    ShareInfoNote(
                        text: "It goes into the account you're signed in to\(email.isEmpty ? "" : ", \(email)"). Your library and history stay yours.",
                        symbol: "person"
                    )
                    .padding(.horizontal, -VeraSpace.gutter)
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.md)
                .padding(.bottom, VeraSpace.xxl)
                .frame(maxWidth: 680, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)

            VeraButton(label: busy ? "Checking…" : "Continue", kind: .primary, wide: true) {
                lookUp(cleanCode)
            }
            .disabled(busy || cleanCode.count != 8)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.top, VeraSpace.md)
            .padding(.bottom, VeraSpace.xl)
            .frame(maxWidth: 680)
        }
        .frame(maxWidth: .infinity)
        .screenBackground()
        .navigationTitle("Use a code")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button("Close") { onClose() }
                    .disabled(busy)
            }
        }
        .onAppear { focused = true }
    }

    private func lookUp(_ code: String) {
        guard code.count == 8, !busy, stremio.sameProfileSession(generation, viewerTag: viewerTag) else { return }
        let gen = generation
        let whoTag = viewerTag
        busy = true
        problem = nil
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let r = await stremio.veraShare("Peek", code)
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            busy = false
            // (another code was typed since: this answer isn't about it)
            guard cleanCode == code else { return }
            guard var r else {
                problem = "Vera isn't ready yet. Try again in a moment."
                return
            }
            if let err = r.text("error") {
                problem = err
            } else {
                r["code"] = code
                preview = r
                if !r.string("resumeStatus").isEmpty { working = true }
            }
        }
    }
}

private struct SharePreviewView: View {
    var preview: JSON
    var onBack: () -> Void
    var onRequest: () -> Void
    var onNotNow: () -> Void

    @State private var showAll = false

    private var name: String {
        let n = preview.string("name")
        return n.isEmpty ? "Their" : n
    }

    private var theirs: [JSON] { preview.objects("addons") }
    private var mine: [JSON] { preview.objects("mine") }
    private var visibleTheirs: [JSON] { (showAll || theirs.count <= 5) ? theirs : Array(theirs.prefix(4)) }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: VeraSpace.lg) {
                        ViewerFace(viewer: Viewer(id: "", name: name, rgb: ShareParts.colourRgb(name)), size: 56)
                        VStack(alignment: .leading, spacing: VeraSpace.hair) {
                            Text("From \(name)")
                                .veraFont(.sheet)
                                .foregroundStyle(Dx.text)
                            Text("Code \(ShareParts.shown(preview.string("code")))\(preview.bool("keep") ? " · kept up to date" : " · a copy")")
                                .veraFont(.small)
                                .foregroundStyle(Dx.muted)
                        }
                    }
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.top, VeraSpace.md)

                    SettingsGroupHeading(title: "Addons")
                    ForEach(Array(visibleTheirs.enumerated()), id: \.offset) { _, addon in
                        ShareAddonRow(addon: addon)
                    }
                    if !showAll && theirs.count > 5 {
                        Button {
                            VeraHaptics.tick()
                            showAll = true
                        } label: {
                            Text("Show all \(theirs.count)")
                                .veraFont(.control)
                                .foregroundStyle(Dx.muted)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, VeraSpace.gutter)
                                .padding(.vertical, VeraSpace.md)
                        }
                        .buttonStyle(.plain)
                    }

                    if !mine.isEmpty {
                        SettingsGroupHeading(title: "Already on your account")
                        ForEach(Array(mine.enumerated()), id: \.offset) { _, addon in
                            ShareAddonRow(addon: addon, faint: true)
                        }
                    }

                    let home = preview.bool("home")
                    let settings = preview.bool("settings")
                    SettingsGroupHeading(title: "Also")
                    if home {
                        ShareAlsoRow(symbol: "house", title: "Home", note: "\(name)'s rows, in \(name)'s order")
                    }
                    if settings {
                        ShareAlsoRow(symbol: "gearshape", title: "Settings", note: "What Home shows, streams, skipping and episodes")
                    }
                    if !home && !settings {
                        ShareInfoNote(text: "Only the addons: your Home and settings stay as they are.", symbol: nil)
                    }
                    ShareInfoNote(
                        text: "Streams come through whatever \(name) set up inside these addons, like a debrid service. You can disconnect anytime."
                    )
                    .padding(.top, VeraSpace.md)
                }
                .frame(maxWidth: 680, alignment: .leading)
                .frame(maxWidth: .infinity)
                .padding(.bottom, VeraSpace.xxl)
            }

            VStack(spacing: VeraSpace.sm) {
                VeraButton(label: "Request setup", kind: .primary, wide: true) { onRequest() }
                    .padding(.horizontal, VeraSpace.gutter)
                VeraButton(label: "Not now", wide: true) { onNotNow() }
                    .padding(.horizontal, VeraSpace.gutter)
            }
            .padding(.top, VeraSpace.md)
            .padding(.bottom, VeraSpace.xl)
            .frame(maxWidth: 680)
        }
        .frame(maxWidth: .infinity)
        .screenBackground()
        .navigationTitle("\(name)'s setup")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                Button("Back") { onBack() }
            }
        }
    }
}

private struct ShareSettingUpView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dynamicTypeSize) private var textSize

    var preview: JSON
    var generation: Int
    var viewerTag: String?
    var onHome: () -> Void
    var onClose: () -> Void

    @State private var done: Set<String> = []
    @State private var approvedOwner: String?
    @State private var sas = ""
    @State private var waitingApproval = true
    @State private var finished = false
    @State private var problem: String?
    @State private var canRetry = true
    @State private var attempt = 0

    private var name: String {
        let n = preview.string("name")
        return n.isEmpty ? "their" : n
    }

    private var steps: [(key: String, label: String)] {
        let count = preview.objects("addons").count
        var list: [(key: String, label: String)] = [
            ("addons", count == 1 ? "1 addon added" : "\(count) addons added"),
        ]
        if preview.bool("home") { list.append(("home", "Home matches \(name)'s")) }
        if preview.bool("settings") { list.append(("settings", "Settings copied")) }
        return list
    }

    private var headline: String {
        if problem != nil { return "Couldn't finish" }
        if finished { return "You're set" }
        if waitingApproval { return "Waiting for \(name)…" }
        return "Setting you up…"
    }

    private var bodyLine: String {
        if let problem { return problem }
        if waitingApproval {
            if !sas.isEmpty {
                return "Ask \(name) to tap Approve on their Vera.\nSecurity code: \(sas) — make sure their screen matches.\nClosing this screen leaves your request active until they respond."
            }
            return "Ask \(name) to tap Approve on their Vera. Closing this screen leaves your request active until they respond."
        }
        if !finished { return "This takes a few seconds." }
        if preview.bool("keep") {
            return "\(name) will see you in their list. Their changes reach you when Vera opens — you can disconnect anytime."
        }
        return "\(name) will see you in their list. You have a copy of their setup."
    }

    var body: some View {
        VStack(spacing: 0) {
            // (in the middle while it fits, and scrolls when it doesn't: the security code is in it)
            GeometryReader { space in
                ScrollView {
                    VStack(spacing: VeraSpace.lg) {
                        ShareSettingUpRing(finished: finished, failed: problem != nil)
                        Text(headline)
                            .veraFont(.editorial)
                            .foregroundStyle(Dx.ivory)
                            .multilineTextAlignment(.center)
                            .accessibilityAddTraits(.isHeader)
                        Text(bodyLine)
                            .veraFont(.body)
                            .foregroundStyle(Dx.muted)
                            .multilineTextAlignment(.center)
                        VStack(alignment: .leading, spacing: VeraSpace.md) {
                            ForEach(steps, id: \.key) { step in
                                ShareCheckRow(label: step.label, done: done.contains(step.key))
                            }
                        }
                        .frame(maxWidth: textSize.isAccessibilitySize ? .infinity : 280, alignment: .leading)
                        .padding(.top, VeraSpace.md)
                    }
                    .padding(.horizontal, textSize.isAccessibilitySize ? VeraSpace.gutter : VeraSpace.xxxl)
                    .padding(.vertical, VeraSpace.lg)
                    .frame(maxWidth: .infinity, minHeight: space.size.height)
                }
                .scrollBounceBehavior(.basedOnSize)
            }
            VStack(spacing: VeraSpace.sm) {
                if problem != nil {
                    if canRetry {
                        VeraButton(label: "Try again", kind: .primary, wide: true) { attempt += 1 }
                    }
                    VeraButton(label: "Close", wide: true) { onClose() }
                } else if waitingApproval {
                    VeraButton(label: "Close", wide: true) { onClose() }
                } else {
                    VeraButton(label: "Done", kind: .primary, wide: true) { onHome() }
                        .opacity(finished ? 1 : 0)
                        .disabled(!finished)
                }
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.top, VeraSpace.md)
            .padding(.bottom, VeraSpace.xl)
            .frame(maxWidth: 680)
        }
        .frame(maxWidth: .infinity)
        .screenBackground()
        .navigationBarBackButtonHidden(!finished && problem == nil && !waitingApproval)
        .task(id: attempt) { await runSetup() }
    }

    private func runSetup() async {
        problem = nil
        canRetry = true
        if sas.isEmpty { sas = preview.string("sas") }
        let code = preview.string("code")
        var owner = approvedOwner

        if owner == nil {
            guard !Task.isCancelled, stremio.sameProfileSession(generation, viewerTag: viewerTag) else { return }
            waitingApproval = true
            let claimed = await stremio.veraShare("Claim", code)
            guard !Task.isCancelled, stremio.sameProfileSession(generation, viewerTag: viewerTag) else { return }
            guard let claimed, claimed.text("error") == nil else {
                waitingApproval = false
                problem = claimed?.text("error") ?? "Vera isn't ready yet. Try again in a moment."
                canRetry = ShareParts.canRetry(reason: claimed?.string("reason") ?? "")
                return
            }
            let claimedSas = claimed.string("sas")
            if !claimedSas.isEmpty { sas = claimedSas }

            var approved: JSON?
            while approved == nil {
                guard !Task.isCancelled, stremio.sameProfileSession(generation, viewerTag: viewerTag) else { return }
                guard let st = await stremio.veraShare("ClaimState", code) else {
                    try? await Task.sleep(for: .milliseconds(2500))
                    continue
                }
                guard !Task.isCancelled, stremio.sameProfileSession(generation, viewerTag: viewerTag) else { return }
                if let err = st.text("error") {
                    waitingApproval = false
                    problem = err
                    canRetry = ShareParts.canRetry(reason: st.string("reason"))
                    return
                }
                let polledSas = st.string("sas")
                if !polledSas.isEmpty && polledSas != sas { sas = polledSas }
                if st.string("status") == "approved" {
                    approved = st
                } else {
                    try? await Task.sleep(for: .milliseconds(2500))
                }
            }
            owner = approved?.string("owner")
            approvedOwner = owner
            waitingApproval = false
        }

        guard let resolvedOwner = owner, !resolvedOwner.isEmpty else {
            problem = "Couldn't confirm the approval. Try again."
            return
        }

        for step in steps {
            if done.contains(step.key) { continue }
            guard !Task.isCancelled, stremio.sameProfileSession(generation, viewerTag: viewerTag) else { return }
            let r = await stremio.veraShare("Step", resolvedOwner, step.key)
            guard !Task.isCancelled, stremio.sameProfileSession(generation, viewerTag: viewerTag) else { return }
            guard let r, r.text("error") == nil else {
                problem = r?.text("error") ?? "Vera took too long. Try again."
                canRetry = ShareParts.canRetry(reason: r?.string("reason") ?? "")
                return
            }
            done.insert(step.key)
        }

        guard !Task.isCancelled, stremio.sameProfileSession(generation, viewerTag: viewerTag) else { return }
        let finish = await stremio.veraShare("Step", resolvedOwner, "done")
        guard !Task.isCancelled, stremio.sameProfileSession(generation, viewerTag: viewerTag) else { return }
        guard let finish, finish.text("error") == nil else {
            problem = finish?.text("error") ?? "Vera took too long. Try again."
            canRetry = ShareParts.canRetry(reason: finish?.string("reason") ?? "")
            return
        }

        await stremio.veraAfterShare()
        guard !Task.isCancelled, stremio.sameProfileSession(generation, viewerTag: viewerTag) else { return }
        finished = true
        VeraHaptics.confirm()
    }
}
